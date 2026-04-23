# Implementing Document Search (Classic) in knowledge-mvp

This guide explains step-by-step how to add a **document-level search endpoint** to the knowledge-mvp — both standard keyword search (BM25) and AI hybrid search — adapted for general office documents.

---

## Table of Contents

1. [What We Are Building](#1-what-we-are-building)
2. [Do We Need a New Weaviate Collection?](#2-do-we-need-a-new-weaviate-collection)
3. [Step 1 — Add the `Doc_documents` Weaviate Collection](#3-step-1--add-the-doc_documents-weaviate-collection)
4. [Step 2 — Populate the Collection on Ingestion](#4-step-2--populate-the-collection-on-ingestion)
5. [Step 3 — Add the Query Service](#5-step-3--add-the-query-service)
6. [Step 4 — Add the Query Controller](#6-step-4--add-the-query-controller)
7. [Step 5 — Wire Everything Into the Module](#7-step-5--wire-everything-into-the-module)
8. [How the Two Search Modes Work](#8-how-the-two-search-modes-work)
9. [Differences From murr-shopfloor](#9-differences-from-murr-shopfloor)

---

## 1. What We Are Building

A `GET /search` endpoint that returns a list of matching **documents** (not chunks) for a given query:

```
GET /search?q=annual+budget&isAiSearch=true&tags=finance&documentType=report&limit=20&offset=0
```

Response:
```json
{
  "documents": [
    {
      "docId": "...",
      "docName": "Annual Budget 2024.pdf",
      "description": "Finance department annual budget overview",
      "tags": ["finance", "budget"],
      "documentType": "report",
      "detectedLanguage": "en",
      "score": 0.91,
      "createdAt": "2024-03-01T10:00:00Z"
    }
  ],
  "total": 1,
  "offset": 0,
  "limit": 20
}
```

There are **two search modes**:

| Mode | When | How |
|---|---|---|
| Standard (BM25) | `isAiSearch=false` or no query | Keyword search — fast, no embeddings |
| AI Hybrid | `isAiSearch=true` + query present | BM25 + vector similarity, uses `EmbeddingService` |

---

## 2. Do We Need a New Weaviate Collection?

**Yes.** The existing Weaviate collections are:

| Collection | Purpose | Vectors? |
|---|---|---|
| `Doc_parent_chunks` | Large text chunks (context for LLM) | No |
| `Doc_child_chunks` | Small searchable text units | Yes |

Both are chunk-level, not document-level. Searching them returns matching **chunks**, not documents, making pagination and document-level ranking awkward.

We need a third collection:

| Collection | Purpose | Vectors? |
|---|---|---|
| `Doc_documents` | One record per ingested document — metadata + embedding | Yes |

This is a direct equivalent of the `Documents` collection in murr-shopfloor, adapted to remove all product-related fields and replace them with office document metadata (`tags`, `documentType`, `detectedLanguage`).

---

## 3. Step 1 — Add the `Doc_documents` Weaviate Collection

### 3.1 Add the schema in `weaviate.service.ts`

In `src/vectorstore/weaviate.service.ts`, add a new constant and extend `ensureCollections`:

```typescript
// At the top with the other collection constants
const DOCUMENTS_COLLECTION = 'Doc_documents';
```

Inside `ensureCollections()`, add:

```typescript
await this.ensureCollection(DOCUMENTS_COLLECTION, [
  { name: 'docId',            dataType: ['text'] },  // links to MySQL DocumentEntity.id
  { name: 'docName',          dataType: ['text'] },  // display name — searchable
  { name: 'description',      dataType: ['text'] },  // AI or user-provided summary
  { name: 'tags',             dataType: ['text[]'] },// ["finance", "Q2-2024"]
  { name: 'documentType',     dataType: ['text'] },  // "report", "letter", "contract"
  { name: 'detectedLanguage', dataType: ['text'] },  // "en", "am", "am+en"
  { name: 'userId',           dataType: ['text'] },  // owner — for access control
  { name: 'isPublic',         dataType: ['boolean'] },
  { name: 'allowedRoles',     dataType: ['text[]'] },
  { name: 'ingestedAt',       dataType: ['date'] },
], true); // vectorised — this is what gets searched
```

### 3.2 Add write and delete methods on `WeaviateService`

Add these methods to the `WeaviateService` class:

```typescript
/** Upserts the whole-document metadata record in Weaviate. */
async upsertDocumentMetadata(
  docId: string,
  docName: string,
  description: string | null,
  tags: string[],
  documentType: string | null,
  detectedLanguage: string | null,
  userId: string,
  isPublic: boolean,
  allowedRoles: string[],
  vector: number[],
): Promise<void> {
  // Delete any existing record first (idempotent upsert)
  await this.deleteDocumentMetadata(docId);

  await this.client.data.creator()
    .withClassName(DOCUMENTS_COLLECTION)
    .withId(uuidv4())
    .withVector(vector)
    .withProperties({
      docId,
      docName,
      description:      description      ?? '',
      tags:             tags             ?? [],
      documentType:     documentType     ?? '',
      detectedLanguage: detectedLanguage ?? '',
      userId,
      isPublic,
      allowedRoles:     allowedRoles     ?? [],
      ingestedAt:       new Date().toISOString(),
    })
    .do();

  this.logger.debug(`Upserted Doc_documents entry for docId: ${docId}`);
}

/** Removes the whole-document metadata record from Weaviate. */
async deleteDocumentMetadata(docId: string): Promise<void> {
  await this.client.batch
    .objectsBatchDeleter()
    .withClassName(DOCUMENTS_COLLECTION)
    .withWhere({
      path: ['docId'],
      operator: 'Equal' as const,
      valueText: docId,
    })
    .do();
}
```

Also extend the existing `deleteByDocId` method to include the new collection:

```typescript
async deleteByDocId(docId: string): Promise<void> {
  // Add DOCUMENTS_COLLECTION to the loop
  for (const collection of [CHILD_COLLECTION, PARENT_COLLECTION, DOCUMENTS_COLLECTION]) {
    // ... existing code
  }
}
```

---

## 4. Step 2 — Populate the Collection on Ingestion

The `Doc_documents` entry must be written **after ingestion completes**, when we have the document text for embedding. The right place is the ingestion worker (`ingestion-worker.service.ts`), immediately after calling `markIngested`.

### 4.1 Inject the dependencies

In `IngestionWorkerService` (or wherever `markIngested` is called), inject:
- `WeaviateService`
- `EmbeddingService`
- `DocumentService` (to read the document's metadata)

### 4.2 Write the document metadata after successful ingestion

```typescript
// After: await this.documentService.markIngested(doc.id, result.chunkCount)

const docEntity = await this.documentService.getById(doc.id, doc.userId);

// Build a searchable text blob from metadata
const textToEmbed = [
  docEntity.docName,
  docEntity.description ?? '',
  (docEntity.tags ?? []).join(' '),
  docEntity.documentType ?? '',
].join(' ').trim();

const vector = await this.embeddingService.embedText(textToEmbed);

await this.weaviateService.upsertDocumentMetadata(
  docEntity.id,
  docEntity.docName,
  docEntity.description,
  docEntity.tags ?? [],
  docEntity.documentType,
  docEntity.detectedLanguage,
  docEntity.userId,
  docEntity.isPublic,
  docEntity.allowedRoles ?? [],
  vector,
);
```

> **Note:** If the document metadata is later updated via `PATCH /documents/:docId` (e.g. user changes tags or description), re-call `upsertDocumentMetadata` with the new values to keep Weaviate in sync. This can be added at the end of `DocumentService.updateDocument`.

---

## 5. Step 3 — Add the Query Service

Create `src/query/query.service.ts`:

```typescript
import { Injectable, Logger } from '@nestjs/common';
import NodeCache from 'node-cache';
import hash from 'object-hash';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { AuthInfo } from '../auth/auth.types';

// ─── DTOs ────────────────────────────────────────────────────────────────────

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
}

export interface DocumentsResponse {
  documents: DocumentSearchResult[];
  total: number;
  offset: number;
  limit: number;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const DOCUMENTS_COLLECTION = 'Doc_documents';
const MIN_SCORE = 0.2;
const AI_SEARCH_ALPHA = 0.65; // 0 = pure BM25, 1 = pure vector

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class QueryService {
  private readonly logger = new Logger(QueryService.name);

  // Cache standard (BM25) search results for 1 hour
  private readonly standardSearchCache = new NodeCache({ stdTTL: 60 * 60, useClones: false });

  // Cache AI (hybrid) search results for 1 hour
  private readonly aiSearchCache = new NodeCache({ stdTTL: 60 * 60, useClones: false });

  constructor(
    private readonly weaviate: WeaviateService,
    private readonly embedding: EmbeddingService,
  ) {}

  async queryDocuments(auth: AuthInfo, params: QueryParams): Promise<DocumentsResponse> {
    const { q, isAiSearch, offset, limit } = params;

    const { documents, total } =
      isAiSearch && q
        ? await this.getDocumentsByHybridSearch(auth, params)
        : await this.getDocumentsByQuery(auth, params);

    return { documents, total, offset, limit };
  }

  // ── AI Hybrid Search ───────────────────────────────────────────────────────

  private async getDocumentsByHybridSearch(
    auth: AuthInfo,
    params: QueryParams,
  ): Promise<{ documents: DocumentSearchResult[]; total: number }> {
    const { q, offset, limit } = params;
    if (!q) return { documents: [], total: 0 };

    // Cache key excludes pagination — we cache all results and slice
    const cacheKey = hash({ q, filters: params.filters, userId: auth.userId, role: auth.role });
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

    // Build the hybrid query using weaviate-ts-client v2 API
    let query = this.weaviate['client'].graphql  // access internal client
      .get()
      .withClassName(DOCUMENTS_COLLECTION)
      .withHybrid({
        query: q,
        ...(vector ? { vector } : {}),
        alpha: AI_SEARCH_ALPHA,
        properties: ['docName^2', 'description', 'tags^1.5', 'documentType'],
      })
      .withLimit(500)
      .withFields('docId docName description tags documentType detectedLanguage ingestedAt _additional { score }');

    if (whereFilter) {
      query = query.withWhere(whereFilter);
    }

    const result = await query.do();
    const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];

    return hits
      .filter((h) => (h._additional?.score ?? 0) >= MIN_SCORE)
      .map((h) => this.mapHit(h));
  }

  // ── Standard BM25 Search ───────────────────────────────────────────────────

  private async getDocumentsByQuery(
    auth: AuthInfo,
    params: QueryParams,
  ): Promise<{ documents: DocumentSearchResult[]; total: number }> {
    const { q, offset, limit } = params;

    const cacheKey = hash({ q: q ?? '', filters: params.filters, userId: auth.userId, role: auth.role });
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
      // BM25 keyword search
      let query = this.weaviate['client'].graphql
        .get()
        .withClassName(DOCUMENTS_COLLECTION)
        .withBm25({
          query: q,
          properties: ['docName', 'description', 'tags', 'documentType'],
        })
        .withLimit(500)
        .withFields('docId docName description tags documentType detectedLanguage ingestedAt _additional { score }');

      if (whereFilter) {
        query = query.withWhere(whereFilter);
      }

      const result = await query.do();
      const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];

      return hits
        .filter((h) => (h._additional?.score ?? 0) >= MIN_SCORE)
        .map((h) => this.mapHit(h));
    } else {
      // Browse mode — no query, just filters
      let query = this.weaviate['client'].graphql
        .get()
        .withClassName(DOCUMENTS_COLLECTION)
        .withLimit(500)
        .withFields('docId docName description tags documentType detectedLanguage ingestedAt _additional { score }');

      if (whereFilter) {
        query = query.withWhere(whereFilter);
      }

      const result = await query.do();
      const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];
      return hits.map((h) => this.mapHit(h));
    }
  }

  // ── Access Control Filter ──────────────────────────────────────────────────

  /**
   * Restricts results to documents the current user can see:
   *   - isPublic = true, OR
   *   - allowedRoles contains the user's role
   *
   * Then stacks any additional metadata filters on top.
   */
  private buildAccessFilter(
    auth: AuthInfo,
    filters: QueryParams['filters'],
  ): object | undefined {
    const accessFilter = {
      operator: 'Or',
      operands: [
        { path: ['isPublic'], operator: 'Equal', valueBoolean: true },
        { path: ['allowedRoles'], operator: 'ContainsAny', valueTextArray: [auth.role] },
        { path: ['userId'], operator: 'Equal', valueText: auth.userId },
      ],
    };

    const metaFilters: object[] = [];

    if (filters.tags && filters.tags.length > 0) {
      metaFilters.push({
        path: ['tags'],
        operator: 'ContainsAny',
        valueTextArray: filters.tags,
      });
    }

    if (filters.documentType) {
      metaFilters.push({
        path: ['documentType'],
        operator: 'Equal',
        valueText: filters.documentType,
      });
    }

    if (filters.detectedLanguage) {
      metaFilters.push({
        path: ['detectedLanguage'],
        operator: 'Equal',
        valueText: filters.detectedLanguage,
      });
    }

    if (metaFilters.length === 0) {
      return accessFilter;
    }

    return {
      operator: 'And',
      operands: [accessFilter, ...metaFilters],
    };
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private mapHit(h: any): DocumentSearchResult {
    return {
      docId:            h.docId            ?? '',
      docName:          h.docName          ?? '',
      description:      h.description      ?? '',
      tags:             h.tags             ?? [],
      documentType:     h.documentType     ?? '',
      detectedLanguage: h.detectedLanguage ?? '',
      score:            h._additional?.score ?? 0,
      ingestedAt:       h.ingestedAt       ?? '',
    };
  }
}
```

> **Note on `weaviate['client']`:** The `WeaviateService` keeps `client` as a private field. You can either expose it via a getter, or add the BM25/fetch query methods directly on `WeaviateService` (recommended — keeps Weaviate logic in one place). The pattern above is shown for clarity.

---

## 6. Step 4 — Add the Query Controller

Create `src/query/query.controller.ts`:

```typescript
import { Controller, Get, Query } from '@nestjs/common';
import { GetAuth } from '../auth/get-auth.decorator';
import { AuthInfo } from '../auth/auth.types';
import { QueryService } from './query.service';

@Controller('search')
export class QueryController {
  constructor(private readonly queryService: QueryService) {}

  @Get()
  async search(
    @GetAuth() auth: AuthInfo,
    @Query('q') q?: string,
    @Query('isAiSearch') isAiSearchRaw?: string,
    @Query('offset') offsetRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('tags') tagsRaw?: string,
    @Query('documentType') documentType?: string,
    @Query('detectedLanguage') detectedLanguage?: string,
  ) {
    const isAiSearch = isAiSearchRaw === 'true';
    const offset = Math.max(0, parseInt(offsetRaw ?? '0', 10) || 0);
    const limit = Math.min(100, Math.max(1, parseInt(limitRaw ?? '20', 10) || 20));
    const tags = tagsRaw
      ? tagsRaw.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
      : undefined;

    return this.queryService.queryDocuments(auth, {
      q: q?.trim() || undefined,
      isAiSearch,
      offset,
      limit,
      filters: { tags, documentType, detectedLanguage },
    });
  }
}
```

---

## 7. Step 5 — Wire Everything Into the Module

Create `src/query/query.module.ts`:

```typescript
import { Module } from '@nestjs/common';
import { QueryController } from './query.controller';
import { QueryService } from './query.service';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { SharedModule } from '../shared/shared.module';

@Module({
  imports: [VectorstoreModule, SharedModule],
  controllers: [QueryController],
  providers: [QueryService],
  exports: [QueryService],
})
export class QueryModule {}
```

Then register it in `src/app.module.ts`:

```typescript
import { QueryModule } from './query/query.module';

// In @Module imports array:
QueryModule,
```

Install the `node-cache` and `object-hash` packages if not already present:

```bash
pnpm add node-cache object-hash
pnpm add -D @types/object-hash
```

---

## 8. How the Two Search Modes Work

### 8.1 Standard Search (`isAiSearch=false`)

```
GET /search?q=budget+report&tags=finance
```

1. Build access filter (isPublic OR role OR owner) + metadata filters (tags, documentType, etc.).
2. If `q` is provided: run **BM25** on `Doc_documents` across `docName`, `description`, `tags`, `documentType`. Filter out results with score < `0.2`.
3. If no `q`: run `fetchObjects` — returns all accessible documents matching the metadata filters. Useful for the browse/filter panel.
4. Cache result for 1 hour. Apply pagination on the cached array.

### 8.2 AI Hybrid Search (`isAiSearch=true`)

```
GET /search?q=quarterly+financial+overview&isAiSearch=true
```

1. Embed the query string using `EmbeddingService.embedText(q)`.
2. Run a **hybrid search** (BM25 + vector, `alpha=0.65`) on `Doc_documents`.
   - `docName` and `tags` get higher BM25 weight (`^2`, `^1.5`).
   - Vector similarity uses the embedding stored at ingestion time.
3. Falls back to BM25-only if embedding fails.
4. Filter out results with score < `0.2`.
5. Cache and paginate as above.

### 8.3 Search Flow Diagram

```
GET /search?q=...&isAiSearch=...
            |
            v
    QueryService.queryDocuments()
            |
     isAiSearch && q?
      /           \
    Yes            No
     |              |
  embedText(q)    BM25 or fetchObjects
     |              |
  Hybrid search    Filter + sort
  (BM25 + vector)   |
     |              |
  Filter score    Results
  >= MIN_SCORE      |
     |              |
     └──────┬───────┘
            |
       Cache (1h)
            |
       Paginate (slice)
            |
       Return DocumentsResponse
```

---

## 9. Differences From murr-shopfloor

Since the reference implementation in murr-shopfloor is product-focused, here is a clear mapping of what was changed or removed for the knowledge-mvp:

| murr-shopfloor | knowledge-mvp | Reason |
|---|---|---|
| `productNumbers`, `productNames` fields | Removed | No products in office document context |
| `detectExistingProducts()` pre-filter | Removed | N/A |
| Product number weights in BM25 | Replaced with `tags^1.5` | Tags serve a similar grouping role |
| `channelDocSearch` / `channelInternal` / `channelChat` flags | Replaced with `isPublic` + `allowedRoles` + `userId` | Simpler role-based access model |
| `isMurrelektronikInternal(email)` check | Replaced with `auth.role` / `auth.userId` | General purpose auth |
| `weaviate-client` v3 API (`.query.hybrid()`) | `weaviate-ts-client` v2 API (`.withHybrid()`) | Different SDK version in this project |
| `DOCUMENT_LANGUAGE_LOCALES_MAP` enum | Plain `detectedLanguage` string | No predefined locale enum needed |
| `category` field | `documentType` field | More generic term for office docs |
| Azure Blob file source | Local file storage via `FileService` | Different storage layer |
| `MIN_SCORE = 0.2`, `ALPHA = configurable` | `MIN_SCORE = 0.2`, `ALPHA = 0.65` | Same constants, alpha hardcoded for simplicity |
| Langfuse search logging | Optional — can add later | Not in MVP scope |

### Key client API difference

The murr-shopfloor project uses `weaviate-client` v3 (the newer SDK):
```typescript
// murr-shopfloor (v3)
collection.query.hybrid(q, { alpha: 0.7, fusionType: 'RelativeScore', vector, ... })
```

The knowledge-mvp uses `weaviate-ts-client` v2 (the legacy SDK):
```typescript
// knowledge-mvp (v2)
client.graphql.get().withClassName('...').withHybrid({ query: q, vector, alpha: 0.65 }).do()
```

The logic is identical — only the API surface differs.
