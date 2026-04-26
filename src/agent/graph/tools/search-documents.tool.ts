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
   *
   * Flow: embed query → vector search Weaviate → rerank → format result
   *
   * @param input   Parsed tool call arguments from the LLM
   * @param toolCallId  LangChain tool call ID, used to build the ToolMessage
   * @param config  LangGraph config carrying AgentConfigurable (allowedFileIds, docId)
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
      // 1. Embed the query
      const queryVector = await this.embeddingService.embedText(input.query);

      // 2. Retrieve from Weaviate
      const rawResults = await this.weaviateService.search(
        input.query,
        queryVector,
        this.config.topKRetrieval,
        allowedFileIds,
        docId,
      );

      // 3. Apply minimum score filter
      const filtered = rawResults.filter(
        (r) => r.score >= this.config.minChunkScore,
      );

      this.logger.debug(
        `search_documents: retrieved ${rawResults.length} chunks, ${filtered.length} above min score`,
      );

      if (filtered.length === 0) {
        return this.buildEmptyResult(toolCallId, input.query);
      }

      // 4. Rerank with Cohere if enabled
      let finalChunks: { content: string; filename: string; pageNumber: number }[] =
        filtered.map((r) => r.chunk);

      if (this.config.cohereEnabled && filtered.length > 1) {
        const chunksToRerank: RetrievedChunk[] = filtered.map((r) => ({
          content:    r.chunk.content,
          filename:   r.chunk.filename,
          pageNumber: r.chunk.pageNumber,
          score:      r.score,
        }));

        const reranked = await this.rerankerService.rerank(input.query, chunksToRerank);
        finalChunks = reranked;

        this.logger.debug(
          `search_documents: reranked to ${finalChunks.length} chunks`,
        );
      }

      // 5. Build sources for state (returned to client as citations)
      const sources: AnswerSource[] = finalChunks.map((chunk) => ({
        filename: chunk.filename,
        pageNumber: chunk.pageNumber,
        excerpt: chunk.content.slice(0, 200) + (chunk.content.length > 200 ? '...' : ''),
      }));

      // 6. Format result string for the LLM
      const resultText = this.formatChunksForLlm(finalChunks, input.query);

      this.logger.debug(
        `search_documents: returning ${finalChunks.length} chunks to LLM`,
      );

      return {
        toolMessage: new ToolMessage({
          tool_call_id: toolCallId,
          content: resultText,
        }),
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

  // ─── Private helpers ────────────────────────────────────────────────────────

  private buildEmptyResult(
    toolCallId: string,
    query: string,
  ): SearchDocumentsHandlerResult {
    this.logger.debug(`search_documents: no results for query="${query.slice(0, 60)}"`);

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content: `No relevant document chunks found for query: "${query}". The knowledge base may not contain information on this topic, or try rephrasing the query.`,
      }),
      sources: [],
    };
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
