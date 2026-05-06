import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AppConfigService } from '../../../config/config.service';
import { EmbeddingService } from '../../../shared/llm/embedding.service';
import { RerankerService, RetrievedChunk } from '../../../shared/reranker/reranker.service';
import { WeaviateService } from '../../../vectorstore/weaviate.service';
import { AnswerSource, AgentConfigurable } from '../state';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface SearchDocumentsHandlerResult {
  /** The ToolMessage to append to graph state messages */
  toolMessage: ToolMessage;
  /** Source references to append to graph state sources */
  sources: AnswerSource[];
}

// ─── Tool input schema ────────────────────────────────────────────────────────

const SearchDocumentsSchema = z.object({
  query: z
    .string()
    .min(1)
    .describe(
      'The search query to find relevant document chunks. Be specific — rephrase the user question as a focused search query.',
    ),
  docId: z
    .string()
    .optional()
    .describe(
      'Optional document ID to scope the search to a single document. Omit to search across all accessible documents.',
    ),
});

export type SearchDocumentsInput = z.infer<typeof SearchDocumentsSchema>;

// ─── Tool ─────────────────────────────────────────────────────────────────────

@Injectable()
export class SearchDocumentsTool {
  private readonly logger = new Logger(SearchDocumentsTool.name);

  /**
   * The LangChain tool definition bound to the LLM in the generalist node.
   * The dummy handler here is intentional — the actual execution is done
   * by `handle()` which is called explicitly by the tool execution node.
   * This mirrors the murr platform pattern where tool definition and
   * tool execution are kept separate.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('search_documents tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'search_documents',
      description:
        'Search the internal knowledge base for document chunks relevant to a query. ' +
        'Always call this before answering questions about documents. ' +
        'You can call it multiple times with different queries if needed.',
      schema: SearchDocumentsSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  constructor(
    private readonly embeddingService: EmbeddingService,
    private readonly weaviateService: WeaviateService,
    private readonly rerankerService: RerankerService,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Executes the search_documents tool.
   * Called by the tool execution node when the LLM invokes this tool.
   */
  async handle(
    input: SearchDocumentsInput,
    toolCallId: string,
    config: RunnableConfig,
  ): Promise<SearchDocumentsHandlerResult> {
    const configurable = config?.configurable as AgentConfigurable | undefined;
    const allowedFileIds = configurable?.allowedFileIds ?? [];
    const docId = input.docId ?? configurable?.docId;

    this.logger.debug(
      `search_documents: query="${input.query.slice(0, 80)}", docId=${docId ?? 'none'}, allowedFiles=${allowedFileIds.length}`,
    );

    try {
      const { text, sources } = await this.searchRaw(input.query, docId, allowedFileIds);

      if (!text) {
        return {
          toolMessage: new ToolMessage({
            tool_call_id: toolCallId,
            content: `No relevant document chunks found for query: "${input.query}". The knowledge base may not contain information on this topic, or try rephrasing the query.`,
          }),
          sources: [],
        };
      }

      return {
        toolMessage: new ToolMessage({ tool_call_id: toolCallId, content: text }),
        sources,
      };
    } catch (error) {
      this.logger.error(
        `search_documents failed: ${(error as Error).message}`,
        (error as Error).stack,
      );

      return {
        toolMessage: new ToolMessage({
          tool_call_id: toolCallId,
          content: `Search failed: ${(error as Error).message}. Please try again with a different query.`,
        }),
        sources: [],
      };
    }
  }

  /**
   * Core search logic shared by handle() and GenerateReportTool.
   * Returns the formatted text for the LLM and sources for state.
   * Returns { text: '', sources: [] } when no results are found.
   */
  async searchRaw(
    query: string,
    docId: string | undefined,
    allowedFileIds: string[],
  ): Promise<{ text: string; sources: AnswerSource[] }> {
    // 1. Embed the query
    const queryVector = await this.embeddingService.embedText(query);

    // 2. Retrieve from Weaviate
    const rawResults = await this.weaviateService.search(
      query,
      queryVector,
      this.config.topKRetrieval,
      allowedFileIds,
      docId,
    );

    // 3. Apply minimum score filter
    const filtered = rawResults.filter((r) => r.score >= this.config.minChunkScore);

    this.logger.debug(
      `searchRaw: query="${query.slice(0, 60)}" → ${rawResults.length} raw, ${filtered.length} above min score`,
    );

    if (filtered.length === 0) {
      return { text: '', sources: [] };
    }

    // 4. Rerank with Cohere if enabled
    let finalChunks: { content: string; filename: string; pageNumber: number; docId: string }[] =
      filtered.map((r) => r.chunk);

    if (this.config.cohereEnabled && filtered.length > 1) {
      const chunksToRerank: RetrievedChunk[] = filtered.map((r) => ({
        content:    r.chunk.content,
        filename:   r.chunk.filename,
        pageNumber: r.chunk.pageNumber,
        score:      r.score,
        docId:      r.chunk.docId,
      }));

      finalChunks = await this.rerankerService.rerank(query, chunksToRerank);

      this.logger.debug(`searchRaw: reranked to ${finalChunks.length} chunks`);
    }

    // 5. Build sources
    const sources: AnswerSource[] = finalChunks.map((chunk) => ({
      filename:   chunk.filename,
      pageNumber: chunk.pageNumber,
      documentId: chunk.docId,
      excerpt:    this.extractBestExcerpt(chunk.content, query),
    }));

    // 6. Format for LLM
    const text = this.formatChunksForLlm(finalChunks, query);

    return { text, sources };
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Extracts the 1–2 sentences from a chunk that best overlap with the query terms.
   * Simple TF-IDF token overlap — free, instant, no LLM call.
   * Big improvement over head-truncation: shows the relevant sentence, not the heading.
   */
  private extractBestExcerpt(content: string, query: string, maxChars = 300): string {
    const sentences = content
      .split(/(?<=[.!?።])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 10);

    if (sentences.length <= 1) return content.slice(0, maxChars);

    const queryTerms = new Set(
      query.toLowerCase().split(/[\s,.\-–]+/).filter((t) => t.length > 2),
    );

    const scored = sentences.map((sentence, index) => {
      const sentenceTerms = new Set(
        sentence.toLowerCase().split(/[\s,.\-–]+/).filter((t) => t.length > 2),
      );
      let overlap = 0;
      for (const term of queryTerms) {
        if (sentenceTerms.has(term)) overlap++;
      }
      return { sentence, score: queryTerms.size > 0 ? overlap / queryTerms.size : 0, index };
    });

    const top2 = scored
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .sort((a, b) => a.index - b.index)
      .map((s) => s.sentence);

    const excerpt = top2.join(' ');
    return excerpt.length > maxChars ? excerpt.slice(0, maxChars) + '...' : excerpt;
  }

  private formatChunksForLlm(
    chunks: { content: string; filename: string; pageNumber: number }[],
    query: string,
  ): string {
    const context = chunks
      .map(
        (c, i) =>
          `[Source ${i + 1}] From: ${c.filename}, Page ${c.pageNumber}\n${c.content}`,
      )
      .join('\n\n---\n\n');

    return `Search results for: "${query}"\n\n${context}`;
  }
}
