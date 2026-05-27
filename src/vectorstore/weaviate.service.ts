import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import weaviate, { WeaviateClient } from 'weaviate-ts-client';
import { AppConfigService } from '../config/config.service';
import { EmbeddedChildChunk } from '../ingestion/embedder.service';
import { ParentChunk } from '../ingestion/chunker.service';

// ─── Public interfaces ────────────────────────────────────────────────────────

export interface StoredParentChunk {
  /** Weaviate object UUID — used as the link key from child chunks. */
  id: string;
  docId: string;
  filename: string;
  content: string;
  pageNumber: number;
  pageEnd: number;
  chunkIndex: number;
  extractor: string;
  ingestedAt: string;
}

export interface SearchResult {
  chunk: StoredParentChunk;
  score: number;
  /** Page number of the best-scoring child chunk — where to scroll in the PDF. */
  childPageNumber: number;
  /** Content of the best-scoring child chunk — for PDF text highlighting. */
  highlightText: string;
}

// ─── Collection names ─────────────────────────────────────────────────────────

// Weaviate auto-capitalises the first letter of every class name.
const PARENT_COLLECTION = 'Doc_parent_chunks';
const CHILD_COLLECTION  = 'Doc_child_chunks';
/** One Weaviate object per document — metadata + embedding (document-level search). */
export const DOCUMENTS_COLLECTION = 'Doc_documents';

@Injectable()
export class WeaviateService implements OnModuleInit {
  private readonly logger = new Logger(WeaviateService.name);
  private client: WeaviateClient;

  constructor(private readonly config: AppConfigService) {}

  async onModuleInit(): Promise<void> {
    this.client = weaviate.client({
      scheme: 'http',
      host: `${this.config.weaviateHost}:${this.config.weaviatePort}`,
    });

    await this.ensureCollections();
    this.logger.log('Weaviate connected and schema ready');
  }

  /** Lightweight connectivity check — used by the health endpoint. */
  async ping(): Promise<boolean> {
    await this.client.misc.metaGetter().do();
    return true;
  }

  // ─── Schema ──────────────────────────────────────────────────────────────────

  private async ensureCollections(): Promise<void> {
    await this.ensureCollection(PARENT_COLLECTION, [
      { name: 'docId',       dataType: ['text'] },
      { name: 'filename',    dataType: ['text'] },
      { name: 'content',     dataType: ['text'] },
      { name: 'pageNumber',  dataType: ['int']  },
      { name: 'pageEnd',     dataType: ['int']  },
      { name: 'chunkIndex',  dataType: ['int']  },
      { name: 'extractor',   dataType: ['text'] },
      { name: 'ingestedAt',  dataType: ['date'] },
    ], false);  // no vector — parents are fetched by UUID, not searched

    await this.ensureCollection(CHILD_COLLECTION, [
      { name: 'docId',            dataType: ['text'] },
      { name: 'parentChunkId',    dataType: ['text'] },
      { name: 'content',          dataType: ['text'] },
      { name: 'pageNumber',       dataType: ['int']  },
      { name: 'chunkIndex',       dataType: ['int']  },
      { name: 'parentChunkIndex', dataType: ['int']  },
    ], true);   // vectorised — this is what gets searched

    await this.ensureCollection(
      DOCUMENTS_COLLECTION,
      [
        { name: 'docId',            dataType: ['text'] },
        { name: 'docName',          dataType: ['text'] },
        { name: 'description',      dataType: ['text'] },
        { name: 'tags',             dataType: ['text[]'] },
        { name: 'documentType',     dataType: ['text'] },
        { name: 'detectedLanguage', dataType: ['text'] },
        { name: 'userId',           dataType: ['text'] },
        { name: 'isPublic',         dataType: ['boolean'] },
        { name: 'allowedRoles',     dataType: ['text[]'] },
        { name: 'ingestedAt',       dataType: ['date'] },
      ],
      true,
    );
  }

  private async ensureCollection(
    name: string,
    properties: { name: string; dataType: string[] }[],
    _vectorized: boolean,
  ): Promise<void> {
    try {
      await this.client.schema.classGetter().withClassName(name).do();
      this.logger.debug(`Collection "${name}" already exists`);
      return;
    } catch {
      // Collection does not exist — fall through to create it
    }

    try {
      this.logger.log(`Creating collection "${name}"...`);
      await this.client.schema.classCreator().withClass({
        class: name,
        vectorizer: 'none',   // we supply our own vectors
        properties,
      }).do();
      this.logger.log(`Collection "${name}" created`);
    } catch (err: any) {
      // Weaviate auto-capitalises class names; a concurrent restart or prior
      // run may have already created the collection between the check and here.
      if ((err?.message as string ?? '').toLowerCase().includes('already exists')) {
        this.logger.debug(`Collection "${name}" already exists (created on prior run)`);
        return;
      }
      throw err;
    }
  }

  // ─── Write ───────────────────────────────────────────────────────────────────

  /** Whole-document record for `GET /search` (BM25 / hybrid on metadata + stored vector). */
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
    await this.deleteDocumentMetadata(docId);

    await this.client.data
      .creator()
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

    this.logger.debug(`Upserted ${DOCUMENTS_COLLECTION} entry for docId: ${docId}`);
  }

  /** Remove the document-level search record (e.g. before re-upsert or full delete). */
  async deleteDocumentMetadata(docId: string): Promise<void> {
    try {
      await this.client.batch
        .objectsBatchDeleter()
        .withClassName(DOCUMENTS_COLLECTION)
        .withWhere({
          path: ['docId'],
          operator: 'Equal' as const,
          valueText: docId,
        })
        .do();
    } catch (err) {
      this.logger.warn(
        `deleteDocumentMetadata: ${(err as Error).message} (docId=${docId})`,
      );
    }
  }

  // ─── Document search (GraphQL) ─────────────────────────────────────────────

  private docSearchFields =
    'docId docName description tags documentType detectedLanguage ingestedAt _additional { score }';

  /**
   * BM25 on document metadata. `weaviate-ts-client` v2 types may not list `withBm25` — it is valid GraphQL.
   */
  async searchDocumentMetadataByBm25(
    q: string,
    where: object | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let query: any = (this.client.graphql.get() as any)
      .withClassName(DOCUMENTS_COLLECTION)
      .withBm25({
        query: q,
        properties: ['docName', 'description', 'tags', 'documentType'],
      })
      .withLimit(limit)
      .withFields(this.docSearchFields);
    if (where) query = query.withWhere(where);
    const result = await query.do();
    const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];
    return hits;
  }

  /**
   * Glob/Like search on `docName` — catches file name matches that BM25 tokenization misses
   * (e.g. names with underscores, dots, or non-ASCII characters).
   */
  async searchDocumentMetadataByDocName(
    q: string,
    where: object | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const nameFilter = { path: ['docName'], operator: 'Like' as const, valueText: `*${q}*` };
    const combinedWhere = where
      ? { operator: 'And' as const, operands: [where, nameFilter] }
      : nameFilter;
    let query = this.client.graphql
      .get()
      .withClassName(DOCUMENTS_COLLECTION)
      .withLimit(limit)
      .withFields(this.docSearchFields)
      .withWhere(combinedWhere);
    const result = await query.do();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];
    return hits;
  }

  async searchDocumentMetadataByHybrid(
    q: string,
    vector: number[] | undefined,
    where: object | undefined,
    alpha: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const hybridArg: { query: string; alpha: number; properties: string[]; vector?: number[] } = {
      query: q,
      alpha,
      properties: ['docName^2', 'description', 'tags^1.5', 'documentType'],
    };
    if (vector?.length) hybridArg.vector = vector;

    let query = this.client.graphql
      .get()
      .withClassName(DOCUMENTS_COLLECTION)
      .withHybrid(hybridArg)
      .withLimit(limit)
      .withFields(this.docSearchFields);
    if (where) {
      query = query.withWhere(where);
    }
    const result = await query.do();
    const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];
    return hits;
  }

  /**
   * Browse: all objects matching the access/metadata filter (no keyword score).
   */
  async fetchAllDocumentMetadata(
    where: object | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    let query = this.client.graphql
      .get()
      .withClassName(DOCUMENTS_COLLECTION)
      .withLimit(limit)
      .withFields(this.docSearchFields);
    if (where) {
      query = query.withWhere(where);
    }
    const result = await query.do();
    const hits: any[] = result?.data?.Get?.[DOCUMENTS_COLLECTION] ?? [];
    return hits;
  }

  async addParentAndChildChunks(
    docId: string,
    filename: string,
    parentChunks: ParentChunk[],
    embeddedChildren: EmbeddedChildChunk[],
    extractor: string,
    ingestedAt: string,
  ): Promise<void> {
    if (parentChunks.length === 0) return;

    // Assign stable UUIDs to every parent chunk upfront
    const parentIds: string[] = parentChunks.map(() => uuidv4());

    // Store parent chunks (no vectors)
    const parentObjects = parentChunks.map((p, i) => ({
      class: PARENT_COLLECTION,
      id: parentIds[i],
      vector: [],       // weaviate-ts-client ignores empty vector when schema uses none
      properties: {
        docId,
        filename,
        content:    p.content,
        pageNumber: p.pageNumber,
        pageEnd:    p.pageEnd,
        chunkIndex: p.chunkIndex,
        extractor,
        ingestedAt,
      },
    }));

    const parentResult = await this.client.batch
      .objectsBatcher()
      .withObjects(...parentObjects)
      .do();

    const parentErrors = parentResult.filter((r: any) => r.result?.errors);
    if (parentErrors.length > 0) {
      this.logger.error(`${parentErrors.length} parent chunks failed to store`);
    }

    // Store child chunks (with vectors), linking each to its parent UUID
    const childObjects = embeddedChildren.map((c) => ({
      class: CHILD_COLLECTION,
      id: uuidv4(),
      vector: c.vector,
      properties: {
        docId,
        parentChunkId:    parentIds[c.parentChunkIndex],
        content:          c.content,
        pageNumber:       c.pageNumber,
        chunkIndex:       c.chunkIndex,
        parentChunkIndex: c.parentChunkIndex,
      },
    }));

    const BATCH_SIZE = 100;
    for (let i = 0; i < childObjects.length; i += BATCH_SIZE) {
      const batch = childObjects.slice(i, i + BATCH_SIZE);
      const childResult = await this.client.batch
        .objectsBatcher()
        .withObjects(...batch)
        .do();

      const childErrors = childResult.filter((r: any) => r.result?.errors);
      if (childErrors.length > 0) {
        this.logger.error(`${childErrors.length} child chunks failed to store in batch`);
      }
    }

    this.logger.debug(
      `Stored ${parentChunks.length} parent + ${embeddedChildren.length} child chunks for docId: ${docId}`,
    );
  }

  // ─── Search (chunk) ─────────────────────────────────────────────────────────

  /**
   * Fetch the top matching child chunks for a set of document IDs.
   * Used by the document-search endpoint when AI search is on, to attach
   * the actual matching excerpts to each result row.
   */
  async searchChildChunksByDocIds(
    q: string,
    vector: number[] | undefined,
    docIds: string[],
    limit: number,
  ): Promise<Array<{ docId: string; content: string; pageNumber: number; score: number }>> {
    if (docIds.length === 0) return [];

    const whereFilter =
      docIds.length === 1
        ? { path: ['docId'], operator: 'Equal' as const, valueText: docIds[0] }
        : { operator: 'Or' as const, operands: docIds.map((id) => ({ path: ['docId'], operator: 'Equal' as const, valueText: id })) };

    const hybridArg: { query: string; alpha: number; vector?: number[] } = {
      query: q,
      alpha: 0.55,
    };
    if (vector?.length) hybridArg.vector = vector;

    const result = await (this.client.graphql
      .get()
      .withClassName(CHILD_COLLECTION)
      .withHybrid(hybridArg)
      .withLimit(limit)
      .withWhere(whereFilter)
      .withFields('docId content pageNumber _additional { score }') as any)
      .do();

    const hits: any[] = result?.data?.Get?.[CHILD_COLLECTION] ?? [];
    return hits.map((h) => ({
      docId:      h.docId      ?? '',
      content:    h.content    ?? '',
      pageNumber: h.pageNumber ?? 0,
      score:      h._additional?.score ?? 0,
    }));
  }

  /**
   * Child→Parent retrieval:
   *  1. Search doc_child_chunks by vector (topKChildSearch candidates)
   *  2. Collect unique parentChunkIds from results
   *  3. Fetch the corresponding parent chunks by UUID
   *  4. Return parent chunks ordered by the best child score seen for each parent
   *
   * The caller receives rich parent context; the LLM never sees tiny child snippets.
   */
  async search(
    queryText: string,
    queryVector: number[],
    topK: number,
    allowedFileIds: string[],
    docId?: string,
  ): Promise<SearchResult[]> {
    if (allowedFileIds.length === 0) return [];

    this.logger.log(
      `[SOURCE_TRACE] weaviate.search START — query="${queryText.slice(0, 80)}" topK=${topK} allowedDocs=${allowedFileIds.length} scopedDocId=${docId ?? 'none'}`,
    );

    // ── Step 1: search child chunks ───────────────────────────────────────────
    const accessFilter =
      allowedFileIds.length === 1
        ? { path: ['docId'], operator: 'Equal' as const, valueText: allowedFileIds[0] }
        : {
            operator: 'Or' as const,
            operands: allowedFileIds.map((id) => ({
              path: ['docId'],
              operator: 'Equal' as const,
              valueText: id,
            })),
          };

    const whereFilter = docId
      ? {
          operator: 'And' as const,
          operands: [
            accessFilter,
            { path: ['docId'], operator: 'Equal' as const, valueText: docId },
          ],
        }
      : accessFilter;

    let childQuery = this.client.graphql
      .get()
      .withClassName(CHILD_COLLECTION)
      .withHybrid({ query: queryText, vector: queryVector, alpha: 0.55 })
      .withLimit(this.config.topKChildSearch)
      .withWhere(whereFilter)
      .withFields('docId parentChunkId content pageNumber chunkIndex _additional { id score }');

    const childResult = await childQuery.do();
    const childHits: any[] = childResult?.data?.Get?.[CHILD_COLLECTION] ?? [];

    this.logger.log(
      `[SOURCE_TRACE] weaviate child search returned ${childHits.length} hit(s)`,
    );
    if (childHits.length > 0) {
      childHits.forEach((h, i) => {
        this.logger.log(
          `[SOURCE_TRACE]   child[${i}] parentChunkId=${h.parentChunkId} page=${h.pageNumber} score=${Number(h._additional?.score ?? 0).toFixed(4)}`,
        );
      });
    }

    if (childHits.length === 0) return [];

    // ── Step 2: collect unique parent IDs, keeping best child score + info per parent ─
    const parentScoreMap = new Map<string, number>();
    const parentChildInfoMap = new Map<string, { pageNumber: number; content: string }>();
    for (const hit of childHits) {
      const pid: string = hit.parentChunkId;
      const score: number = Number(hit._additional?.score ?? 0);
      if (!parentScoreMap.has(pid) || score > parentScoreMap.get(pid)!) {
        parentScoreMap.set(pid, score);
        parentChildInfoMap.set(pid, {
          pageNumber: hit.pageNumber ?? 0,
          content: hit.content ?? '',
        });
      }
    }

    // Sort parent IDs by descending best child score, take topK
    const rankedParentIds = [...parentScoreMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK)
      .map(([id]) => id);

    this.logger.log(
      `[SOURCE_TRACE] ${parentScoreMap.size} unique parent(s) from child hits → capped to ${rankedParentIds.length} (topK=${topK})`,
    );
    rankedParentIds.forEach((pid, i) => {
      this.logger.log(
        `[SOURCE_TRACE]   ranked parent[${i}] id=${pid} bestChildScore=${Number(parentScoreMap.get(pid) ?? 0).toFixed(4)}`,
      );
    });

    // ── Step 3: fetch parent chunks by UUID ───────────────────────────────────
    const parentFetches = rankedParentIds.map((pid) =>
      this.client.data
        .getterById()
        .withClassName(PARENT_COLLECTION)
        .withId(pid)
        .do()
        .catch(() => null),
    );

    const parentObjects = await Promise.all(parentFetches);

    // ── Step 4: assemble results ──────────────────────────────────────────────
    const results: SearchResult[] = [];

    for (let i = 0; i < rankedParentIds.length; i++) {
      const pid = rankedParentIds[i];
      const obj = parentObjects[i];
      if (!obj) {
        this.logger.log(`[SOURCE_TRACE]   parent[${i}] id=${pid} — fetch returned null, skipping`);
        continue;
      }

      const props = obj.properties as any;
      const childInfo = parentChildInfoMap.get(pid);
      results.push({
        chunk: {
          id:         pid,
          docId:      props.docId      ?? '',
          filename:   props.filename   ?? '',
          content:    props.content    ?? '',
          pageNumber: props.pageNumber ?? 0,
          pageEnd:    props.pageEnd    ?? props.pageNumber ?? 0,
          chunkIndex: props.chunkIndex ?? 0,
          extractor:  props.extractor  ?? '',
          ingestedAt: props.ingestedAt ?? '',
        },
        score: parentScoreMap.get(pid) ?? 0,
        childPageNumber: childInfo?.pageNumber ?? props.pageNumber ?? 0,
        highlightText:   childInfo?.content ?? '',
      });
    }

    this.logger.log(
      `[SOURCE_TRACE] weaviate.search END — returning ${results.length} parent chunk(s)`,
    );
    results.forEach((r, i) => {
      this.logger.log(
        `[SOURCE_TRACE]   result[${i}] chunkId=${r.chunk.id} file="${r.chunk.filename}" page=${r.chunk.pageNumber} score=${r.score.toFixed(4)} contentLen=${r.chunk.content.length}`,
      );
    });

    return results;
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  /**
   * Removes all parent and child chunks for a document.
   * Each collection is deleted independently — if one doesn't exist yet
   * (e.g. a document ingested before the schema migration) we log a warning
   * and continue rather than crashing the delete request.
   */
  async deleteByDocId(docId: string): Promise<void> {
    const whereDocId = {
      path: ['docId'],
      operator: 'Equal' as const,
      valueText: docId,
    };

    for (const collection of [CHILD_COLLECTION, PARENT_COLLECTION, DOCUMENTS_COLLECTION]) {
      try {
        await this.client.batch
          .objectsBatchDeleter()
          .withClassName(collection)
          .withWhere(whereDocId)
          .do();
      } catch (err: any) {
        this.logger.warn(
          `deleteByDocId: skipping "${collection}" for docId ${docId} — ${(err as Error).message}`,
        );
      }
    }

    this.logger.debug(`Deleted all chunks for docId: ${docId}`);
  }

  // ─── Utility ─────────────────────────────────────────────────────────────────

  async listDocuments(): Promise<{ docId: string; filename: string; ingestedAt: string }[]> {
    const result = await this.client.graphql
      .get()
      .withClassName(PARENT_COLLECTION)
      .withFields('docId filename ingestedAt')
      .withLimit(1000)
      .do();

    const raw: any[] = result?.data?.Get?.[PARENT_COLLECTION] ?? [];

    const seen = new Set<string>();
    return raw
      .filter((item) => {
        if (seen.has(item.docId)) return false;
        seen.add(item.docId);
        return true;
      })
      .map((item) => ({
        docId:      item.docId,
        filename:   item.filename,
        ingestedAt: item.ingestedAt,
      }));
  }

  async countByDocId(docId: string): Promise<number> {
    const result = await this.client.graphql
      .get()
      .withClassName(CHILD_COLLECTION)
      .withFields('docId')
      .withWhere({
        path: ['docId'],
        operator: 'Equal' as const,
        valueText: docId,
      })
      .withLimit(10000)
      .do();

    const raw: any[] = result?.data?.Get?.[CHILD_COLLECTION] ?? [];
    return raw.length;
  }
}
