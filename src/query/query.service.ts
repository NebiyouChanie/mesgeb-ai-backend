import { Injectable, Logger } from '@nestjs/common';
import NodeCache from 'node-cache';
import hash from 'object-hash';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { EmbeddingService } from '../shared/llm/embedding.service';
import type { AuthInfo } from '../auth/auth.types';

// ─── DTOs ───────────────────────────────────────────────────────────────────

export interface QueryParams {
  q?: string;
  isAiSearch: boolean;
  offset: number;
  limit: number;
  filters: {
    tags?: string[];
    documentType?: string;
    detectedLanguage?: string;
  };
}

export interface DocumentSearchResult {
  docId: string;
  docName: string;
  description: string;
  tags: string[];
  documentType: string;
  detectedLanguage: string;
  score: number;
  ingestedAt: string;
  /** Top matching chunks — only present when isAiSearch is true. */
  chunks?: Array<{ content: string; pageNumber: number; score: number }>;
}

export interface DocumentsResponse {
  documents: DocumentSearchResult[];
  total: number;
  offset: number;
  limit: number;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const MIN_SCORE = 0.2;
const AI_SEARCH_ALPHA = 0.65;
const FETCH_LIMIT = 500;

@Injectable()
export class QueryService {
  private readonly logger = new Logger(QueryService.name);
  private readonly standardSearchCache = new NodeCache({ stdTTL: 60 * 60, useClones: false });
  private readonly aiSearchCache = new NodeCache({ stdTTL: 60 * 60, useClones: false });

  constructor(
    private readonly weaviate: WeaviateService,
    private readonly embedding: EmbeddingService,
  ) {}

  async queryDocuments(auth: AuthInfo, params: QueryParams): Promise<DocumentsResponse> {
    const { isAiSearch, offset, limit, q } = params;
    const { documents, total } =
      isAiSearch && q
        ? await this.getDocumentsByHybridSearch(auth, params)
        : await this.getDocumentsByQuery(auth, params);
    return { documents, total, offset, limit };
  }

  private async getDocumentsByHybridSearch(
    auth: AuthInfo,
    params: QueryParams,
  ): Promise<{ documents: DocumentSearchResult[]; total: number }> {
    const { q, offset, limit } = params;
    if (!q) return { documents: [], total: 0 };

    const cacheKey = hash({
      q,
      filters: params.filters,
      userId: auth.userId,
      role: auth.role,
    });
    let resultsPromise = this.aiSearchCache.get<Promise<DocumentSearchResult[]>>(cacheKey);
    if (!resultsPromise) {
      resultsPromise = this.fetchByHybridSearch(auth, q, params.filters);
      this.aiSearchCache.set(cacheKey, resultsPromise);
    }
    const allResults = await resultsPromise;
    return {
      documents: allResults.slice(offset, offset + limit),
      total: allResults.length,
    };
  }

  private async fetchByHybridSearch(
    auth: AuthInfo,
    q: string,
    filters: QueryParams['filters'],
  ): Promise<DocumentSearchResult[]> {
    let vector: number[] | undefined;
    try {
      vector = await this.embedding.embedText(q);
    } catch (err) {
      this.logger.warn('Embedding failed — falling back to BM25 only', err);
    }

    const whereFilter = this.buildAccessFilter(auth, filters);
    let hits: Record<string, unknown>[];
    try {
      hits = await this.weaviate.searchDocumentMetadataByHybrid(
        q,
        vector,
        whereFilter,
        AI_SEARCH_ALPHA,
        FETCH_LIMIT,
      );
    } catch (err) {
      this.logger.warn('Hybrid document search failed — using BM25 only', err);
      hits = await this.weaviate.searchDocumentMetadataByBm25(q, whereFilter, FETCH_LIMIT);
    }
    const docs = hits
      .filter((h) => (this.getScore(h) ?? 0) >= MIN_SCORE)
      .map((h) => this.mapHit(h));

    // Attach the top matching chunks so the UI can show what caused each hit.
    const docIds = docs.map((d) => d.docId);
    if (docIds.length > 0) {
      try {
        const CHUNKS_PER_DOC = 3;
        const childHits = await this.weaviate.searchChildChunksByDocIds(
          q,
          vector,
          docIds,
          CHUNKS_PER_DOC * docIds.length,
        );
        const chunksByDoc = new Map<string, Array<{ content: string; pageNumber: number; score: number }>>();
        for (const c of childHits) {
          const arr = chunksByDoc.get(c.docId) ?? [];
          if (arr.length < CHUNKS_PER_DOC) arr.push({ content: c.content, pageNumber: c.pageNumber, score: c.score });
          chunksByDoc.set(c.docId, arr);
        }
        for (const d of docs) d.chunks = chunksByDoc.get(d.docId) ?? [];
      } catch (err) {
        this.logger.warn('Failed to fetch matching chunks for AI search results', err);
      }
    }

    return docs;
  }

  private async getDocumentsByQuery(
    auth: AuthInfo,
    params: QueryParams,
  ): Promise<{ documents: DocumentSearchResult[]; total: number }> {
    const { q, offset, limit } = params;
    const cacheKey = hash({
      q: q ?? '',
      filters: params.filters,
      userId: auth.userId,
      role: auth.role,
    });
    let resultsPromise = this.standardSearchCache.get<Promise<DocumentSearchResult[]>>(cacheKey);
    if (!resultsPromise) {
      resultsPromise = this.fetchByBm25OrFetch(auth, q, params.filters);
      this.standardSearchCache.set(cacheKey, resultsPromise);
    }
    const allResults = await resultsPromise;
    return {
      documents: allResults.slice(offset, offset + limit),
      total: allResults.length,
    };
  }

  private async fetchByBm25OrFetch(
    auth: AuthInfo,
    q: string | undefined,
    filters: QueryParams['filters'],
  ): Promise<DocumentSearchResult[]> {
    const whereFilter = this.buildAccessFilter(auth, filters);
    if (q) {
      // Run BM25 keyword search and a docName glob-match in parallel.
      // BM25 tokenization can miss file names with special chars (dots, underscores,
      // non-ASCII), so the Like search acts as a reliable file-name fallback.
      const [bm25Hits, nameHits] = await Promise.all([
        this.weaviate.searchDocumentMetadataByBm25(q, whereFilter, FETCH_LIMIT),
        this.weaviate.searchDocumentMetadataByDocName(q, whereFilter, FETCH_LIMIT).catch(() => [] as Record<string, unknown>[]),
      ]);
      // Merge: BM25 results first (they have relevance scores), then any extra
      // name-matched documents that BM25 didn't return.
      const seen = new Set<string>();
      const merged: Record<string, unknown>[] = [];
      for (const h of [...bm25Hits, ...nameHits]) {
        const id = h.docId as string;
        if (id && !seen.has(id)) {
          seen.add(id);
          merged.push(h);
        }
      }
      return merged.map((h) => this.mapHit(h));
    }
    const hits = await this.weaviate.fetchAllDocumentMetadata(whereFilter, FETCH_LIMIT);
    return hits.map((h) => this.mapHit(h));
  }

  /** Weaviate may return `score` as a number or string; BM25F raw scores are not 0–1 like hybrid fusion. */
  private getScore(h: Record<string, unknown>): number {
    const add = h._additional as { score?: number | string } | undefined;
    const s = add?.score;
    if (s == null) return 0;
    if (typeof s === 'number') return Number.isFinite(s) ? s : 0;
    const n = parseFloat(String(s));
    return Number.isFinite(n) ? n : 0;
  }

  private buildAccessFilter(
    auth: AuthInfo,
    filters: QueryParams['filters'],
  ): object {
    const accessFilter = {
      operator: 'Or',
      operands: [
        { path: ['isPublic'], operator: 'Equal' as const, valueBoolean: true },
        { path: ['allowedRoles'], operator: 'ContainsAny' as const, valueTextArray: [auth.role] },
        { path: ['userId'], operator: 'Equal' as const, valueText: auth.userId },
      ],
    };

    const metaFilters: object[] = [];
    if (filters.tags && filters.tags.length > 0) {
      metaFilters.push({
        path: ['tags'],
        operator: 'ContainsAny' as const,
        valueTextArray: filters.tags,
      });
    }
    if (filters.documentType) {
      metaFilters.push({
        path: ['documentType'],
        operator: 'Equal' as const,
        valueText: filters.documentType,
      });
    }
    if (filters.detectedLanguage) {
      metaFilters.push({
        path: ['detectedLanguage'],
        operator: 'Equal' as const,
        valueText: filters.detectedLanguage,
      });
    }
    if (metaFilters.length === 0) return accessFilter;
    return { operator: 'And', operands: [accessFilter, ...metaFilters] };
  }

  private mapHit(h: Record<string, unknown>): DocumentSearchResult {
    const add = h._additional as { score?: number } | undefined;
    return {
      docId:            (h.docId as string) ?? '',
      docName:          (h.docName as string) ?? '',
      description:      (h.description as string) ?? '',
      tags:             (h.tags as string[]) ?? [],
      documentType:     (h.documentType as string) ?? '',
      detectedLanguage: (h.detectedLanguage as string) ?? '',
      score:            add?.score ?? 0,
      ingestedAt:       (h.ingestedAt as string) ?? '',
    };
  }
}
