import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AppConfigService } from '../../../config/config.service';
import { EmbeddingService } from '../../../shared/llm/embedding.service';
import { RerankerService, RetrievedChunk } from '../../../shared/reranker/reranker.service';
import { WeaviateService, SearchResult } from '../../../vectorstore/weaviate.service';
import { AnswerSource, AgentConfigurable, TurnRegistry, sourceNumber, registerChunks } from '../state';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface SearchDocumentsHandlerResult {
  /** The ToolMessage to append to graph state messages */
  toolMessage: ToolMessage;
  /** Source references to append to graph state sources */
  sources: AnswerSource[];
}

/**
 * Internal working shape carried through the retrieve → rerank → format
 * pipeline. We deliberately keep `chunkId`, `vectorScore` and `rerankScore`
 * on every chunk so they survive reranking and can be copied verbatim into
 * the AnswerSource and into the formatted prompt.
 */
interface WorkChunk {
  chunkId: string;
  content: string;
  filename: string;
  pageNumber: number;
  pageEnd: number;
  docId: string;
  vectorScore: number;
  rerankScore?: number;
  /** Full child chunk content — for PDF text highlighting. */
  highlightText: string;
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
      const { text, sources } = await this.searchRaw(input.query, docId, allowedFileIds, config);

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
    config: RunnableConfig,
  ): Promise<{ text: string; sources: AnswerSource[] }> {
    this.logger.log(
      `[SOURCE_TRACE] ── searchRaw START ──────────────────────────────────────`,
    );
    this.logger.log(
      `[SOURCE_TRACE] query="${query.slice(0, 120)}" docId=${docId ?? 'none'} allowedDocs=${allowedFileIds.length}`,
    );

    // 1. Embed the query
    const queryVector = await this.embeddingService.embedText(query);
    this.logger.debug(`[SOURCE_TRACE] step1: query embedded (${queryVector.length}-dim vector)`);

    // 2. Retrieve from Weaviate
    const configurable = config?.configurable as AgentConfigurable | undefined;
    const orgId = configurable?.orgId ?? null;
    const rawResults = await this.weaviateService.search(
      orgId,
      query,
      queryVector,
      this.config.topKRetrieval,
      allowedFileIds,
      docId,
    );

    this.logger.log(
      `[SOURCE_TRACE] step2: weaviate returned ${rawResults.length} raw parent chunk(s) (topKRetrieval=${this.config.topKRetrieval})`,
    );
    rawResults.forEach((r, i) => {
      this.logger.log(
        `[SOURCE_TRACE]   raw[${i}] chunkId=${r.chunk.id} file="${r.chunk.filename}" page=${r.chunk.pageNumber} vectorScore=${r.score.toFixed(4)}`,
      );
    });

    // 3. Apply adaptive score filter
    const filtered = this.applyAdaptiveFilter(rawResults);

    if (filtered.length === 0) {
      this.logger.debug(`[SOURCE_TRACE] step3: no chunks above min score — returning empty`);
      return { text: '', sources: [] };
    }

    // 4. Build the working set with stable chunkId + vectorScore preserved.
    let finalChunks: WorkChunk[] = filtered.map((r) => ({
      chunkId:       r.chunk.id,
      content:       r.chunk.content,
      filename:      r.chunk.filename,
      pageNumber:    r.chunk.pageNumber,
      pageEnd:       r.chunk.pageEnd,
      docId:         r.chunk.docId,
      vectorScore:   r.score,
      highlightText: r.highlightText,
    }));

    this.logger.debug(`[SOURCE_TRACE] step4: built ${finalChunks.length} WorkChunk(s)`);

    // 5. Rerank with Cohere if enabled. We pass the WorkChunk through as a
    // RetrievedChunk superset so chunkId / vectorScore travel with each
    // candidate via object spread inside the reranker.
    if (this.config.cohereEnabled && finalChunks.length > 0) {
      type RerankPayload = RetrievedChunk & { chunkId: string; vectorScore: number; pageEnd: number; highlightText: string };

      const chunksToRerank: RerankPayload[] = finalChunks.map((c) => ({
        chunkId:       c.chunkId,
        content:       c.content,
        filename:      c.filename,
        pageNumber:    c.pageNumber,
        pageEnd:       c.pageEnd,
        docId:         c.docId,
        score:         c.vectorScore,
        vectorScore:   c.vectorScore,
        highlightText: c.highlightText,
      }));

      this.logger.log(
        `[SOURCE_TRACE] step5: sending ${chunksToRerank.length} chunk(s) to Cohere reranker`,
      );

      const reranked = (await this.rerankerService.rerank(
        query,
        chunksToRerank,
      )) as RerankPayload[];

      finalChunks = reranked.map((r) => ({
        chunkId:       r.chunkId,
        content:       r.content,
        filename:      r.filename,
        pageNumber:    r.pageNumber,
        pageEnd:       r.pageEnd,
        docId:         r.docId,
        vectorScore:   r.vectorScore,
        rerankScore:   r.score,
        highlightText: r.highlightText,
      }));

      this.logger.log(
        `[SOURCE_TRACE] step5: Cohere reranked → ${finalChunks.length} chunk(s) above reranker threshold`,
      );
      finalChunks.forEach((c, i) => {
        this.logger.log(
          `[SOURCE_TRACE]   reranked[${i}] chunkId=${c.chunkId} file="${c.filename}" page=${c.pageNumber} vectorScore=${c.vectorScore.toFixed(4)} rerankScore=${(c.rerankScore ?? 0).toFixed(4)}`,
        );
      });
    } else {
      this.logger.log(
        `[SOURCE_TRACE] step5: Cohere reranker disabled — using vector-score order`,
      );
    }

    // 5b. Cap the survivors to topNToLLM per call. The reranker has already
    // ordered chunks by descending relevance (when enabled); when Cohere is
    // disabled we fall back to vector-score order from Weaviate. Either way
    // we keep the top N so the LLM does not get drowned in marginal context.
    if (finalChunks.length > this.config.topNToLLM) {
      this.logger.log(
        `[SOURCE_TRACE] step5b: capping ${finalChunks.length} → ${this.config.topNToLLM} (topNToLLM limit)`,
      );
      finalChunks = finalChunks.slice(0, this.config.topNToLLM);
    } else {
      this.logger.log(
        `[SOURCE_TRACE] step5b: ${finalChunks.length} chunk(s) ≤ topNToLLM=${this.config.topNToLLM}, no cap needed`,
      );
    }

    // 5c. Log the full raw content of every chunk that will be shown to the LLM.
    finalChunks.forEach((c, i) => {
      this.logger.log(
        `[SOURCE_TRACE] ── chunk[${i}] chunkId=${c.chunkId} file="${c.filename}" page=${c.pageNumber} ──\n${c.content}\n── end chunk[${i}] ──`,
      );
    });

    // 6. Build AnswerSource list for the registry / UI.
    // documentId is critical here — the frontend's CitationPanel uses it to
    // fetch the actual PDF/image. Without it, chip clicks fall back to a
    // popover instead of opening the side drawer.
    const sources: AnswerSource[] = finalChunks.map((chunk) => ({
      chunkId:       chunk.chunkId,
      documentId:    chunk.docId,
      filename:      chunk.filename,
      pageNumber:    chunk.pageNumber,
      pageEnd:       chunk.pageEnd,
      excerpt:       this.extractBestExcerpt(chunk.content, query),
      highlightText: chunk.highlightText,
      vectorScore:   chunk.vectorScore,   // Weaviate hybrid score (always present)
      rerankScore:   chunk.rerankScore,   // Cohere relevance (only when reranker ran)
    }));

    this.logger.log(
      `[SOURCE_TRACE] step6: built ${sources.length} AnswerSource(s) for registry/UI`,
    );
    sources.forEach((s, i) => {
      this.logger.log(
        `[SOURCE_TRACE]   source[${i}] chunkId=${s.chunkId} docId=${s.documentId} file="${s.filename}" page=${s.pageNumber} excerpt="${s.excerpt.slice(0, 60).replace(/\n/g, ' ')}..."`,
      );
    });

    // 7. Register against the turn-level registry and rebind to the canonical
    // AnswerSource for each chunk (so duplicates retrieved by a later search
    // or by another `generate_report` section keep the same `[Source N]`).
    const registry = (config.configurable as AgentConfigurable | undefined)?.registry;
    if (!registry) {
      throw new Error(
        'searchRaw: TurnRegistry missing on configurable. ' +
          'AgentService must initialize `configurable.registry` before invoking the graph.',
      );
    }
    const registered = registerChunks(registry, sources);

    this.logger.log(
      `[SOURCE_TRACE] step7: registry now has ${registry.order.length} unique chunk(s) this turn`,
    );
    registry.order.forEach((id, i) => {
      const s = registry.byId.get(id)!;
      this.logger.log(
        `[SOURCE_TRACE]   registry[${i}] [Source ${i + 1}] chunkId=${id} file="${s.filename}" page=${s.pageNumber}`,
      );
    });

    // 8. Format for LLM using the canonical [Source N] from the registry.
    const text = this.formatChunksForLlm(finalChunks, query, registry);

    this.logger.log(
      `[SOURCE_TRACE] step8: formatted ${finalChunks.length} chunk(s) for LLM (text length=${text.length})`,
    );
    this.logger.debug(`[SOURCE_TRACE] ── searchRaw END ────────────────────────────────────────`);

    return { text, sources: registered };
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Adaptive score filter: threshold = max(absoluteMin, topScore * 0.7).
   * When the best result scores high, noise is filtered aggressively.
   * When the best result is borderline, the threshold relaxes to avoid
   * discarding everything.
   */
  private applyAdaptiveFilter(results: SearchResult[]): SearchResult[] {
    if (results.length === 0) return [];

    const absoluteMin = this.config.minChunkScore;
    const topScore = results[0].score;
    const adaptiveThreshold = Math.max(absoluteMin, topScore * 0.7);

    const filtered = results.filter((r) => r.score >= adaptiveThreshold);

    this.logger.log(
      `[SOURCE_TRACE] step3: adaptive filter (topScore=${topScore.toFixed(3)}, threshold=${adaptiveThreshold.toFixed(3)}, absoluteMin=${absoluteMin}) → ${results.length} raw → ${filtered.length} passed`,
    );

    const dropped = results.filter((r) => r.score < adaptiveThreshold);
    if (dropped.length > 0) {
      dropped.forEach((r, i) => {
        this.logger.log(
          `[SOURCE_TRACE]   dropped[${i}] chunkId=${r.chunk.id} file="${r.chunk.filename}" page=${r.chunk.pageNumber} score=${r.score.toFixed(4)} (below ${adaptiveThreshold.toFixed(3)})`,
        );
      });
    }

    // Always return at least 1 result if the top result passes the absolute minimum
    if (filtered.length === 0 && topScore >= absoluteMin) {
      this.logger.log(
        `[SOURCE_TRACE] step3: adaptive filter dropped all — keeping top result (score=${topScore.toFixed(4)})`,
      );
      return [results[0]];
    }

    return filtered;
  }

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
    chunks: WorkChunk[],
    query: string,
    registry: TurnRegistry,
  ): string {
    const context = chunks
      .map((c) => {
        const n = sourceNumber(registry, c.chunkId);
        const pageLabel = c.pageEnd > c.pageNumber
          ? `Pages ${c.pageNumber}–${c.pageEnd}`
          : `Page ${c.pageNumber}`;
        return [
          `[Source ${n}]`,
          `chunk_id: ${c.chunkId}`,
          `From: ${c.filename}, ${pageLabel}`,
          '',
          c.content,
        ].join('\n');
      })
      .join('\n\n---\n\n');
    return `Search results for: "${query}"\n\n${context}`;
  }
}
