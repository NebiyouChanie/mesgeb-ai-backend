import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { v4 as uuidv4 } from 'uuid';
import weaviate, {
  WeaviateClient,
  Collection,
  Filters,
  dataType,
  vectors,
} from 'weaviate-client';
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

const PARENT_COLLECTION = 'Doc_parent_chunks';
const CHILD_COLLECTION  = 'Doc_child_chunks';
export const DOCUMENTS_COLLECTION = 'Doc_documents';

/** Default tenant for data without an orgId (e.g. pre-migration data). */
const DEFAULT_TENANT = '_default';

const BATCH_SIZE = 100;

// ─── Property type interfaces ─────────────────────────────────────────────────

// Using untyped collections to avoid weaviate-client generic constraints.
// All property access goes through `(obj.properties as any).fieldName`.

@Injectable()
export class WeaviateService implements OnModuleInit {
  private readonly logger = new Logger(WeaviateService.name);
  private client: WeaviateClient;

  constructor(private readonly config: AppConfigService) {}

  async onModuleInit(): Promise<void> {
    this.client = await weaviate.connectToLocal({
      host: this.config.weaviateHost,
      port: this.config.weaviatePort,
      grpcPort: this.config.weaviateGrpcPort,
    });

    await this.ensureCollections();
    this.logger.log('Weaviate v3 connected and schema ready (multi-tenancy enabled)');
  }

  /** Lightweight connectivity check — used by the health endpoint. */
  async ping(): Promise<boolean> {
    await this.client.collections.listAll();
    return true;
  }

  // ─── Tenant helpers ─────────────────────────────────────────────────────────

  private tenantId(orgId: string | null): string {
    return orgId ?? DEFAULT_TENANT;
  }

  private async getParentCollection(orgId: string | null): Promise<Collection> {
    const tid = this.tenantId(orgId);
    const collection = this.client.collections.get(PARENT_COLLECTION);
    await this.ensureTenant(collection, tid);
    return collection.withTenant(tid);
  }

  private async getChildCollection(orgId: string | null): Promise<Collection> {
    const tid = this.tenantId(orgId);
    const collection = this.client.collections.get(CHILD_COLLECTION);
    await this.ensureTenant(collection, tid);
    return collection.withTenant(tid);
  }

  private async getDocMetaCollection(orgId: string | null): Promise<Collection> {
    const tid = this.tenantId(orgId);
    const collection = this.client.collections.get(DOCUMENTS_COLLECTION);
    await this.ensureTenant(collection, tid);
    return collection.withTenant(tid);
  }

  private async ensureTenant(collection: Collection, tenantId: string): Promise<void> {
    const existing = await collection.tenants.getByName(tenantId);
    if (existing) return;
    try {
      await collection.tenants.create({ name: tenantId });
    } catch (err: any) {
      // Race condition: another request may have created it
      if (!String(err?.message ?? '').includes('already exists')) throw err;
    }
  }

  // ─── Schema ──────────────────────────────────────────────────────────────────

  private async ensureCollections(): Promise<void> {
    await this.ensureCollection(PARENT_COLLECTION, [
      { name: 'docId',       dataType: dataType.TEXT },
      { name: 'filename',    dataType: dataType.TEXT },
      { name: 'content',     dataType: dataType.TEXT },
      { name: 'pageNumber',  dataType: dataType.INT },
      { name: 'pageEnd',     dataType: dataType.INT },
      { name: 'chunkIndex',  dataType: dataType.INT },
      { name: 'extractor',   dataType: dataType.TEXT },
      { name: 'ingestedAt',  dataType: dataType.DATE },
    ]);

    await this.ensureCollection(CHILD_COLLECTION, [
      { name: 'docId',            dataType: dataType.TEXT },
      { name: 'parentChunkId',    dataType: dataType.TEXT },
      { name: 'content',          dataType: dataType.TEXT },
      { name: 'pageNumber',       dataType: dataType.INT },
      { name: 'chunkIndex',       dataType: dataType.INT },
      { name: 'parentChunkIndex', dataType: dataType.INT },
    ]);

    await this.ensureCollection(DOCUMENTS_COLLECTION, [
      { name: 'docId',            dataType: dataType.TEXT },
      { name: 'docName',          dataType: dataType.TEXT },
      { name: 'description',      dataType: dataType.TEXT },
      { name: 'tags',             dataType: dataType.TEXT_ARRAY },
      { name: 'documentType',     dataType: dataType.TEXT },
      { name: 'detectedLanguage', dataType: dataType.TEXT },
      { name: 'userId',           dataType: dataType.TEXT },
      { name: 'isPublic',         dataType: dataType.BOOLEAN },
      { name: 'allowedRoles',     dataType: dataType.TEXT_ARRAY },
      { name: 'ingestedAt',       dataType: dataType.DATE },
    ]);
  }

  private async ensureCollection(
    name: string,
    properties: { name: string; dataType: string }[],
  ): Promise<void> {
    const existing = await this.client.collections.listAll();
    if (existing.some((c) => c.name === name)) {
      this.logger.debug(`Collection "${name}" already exists`);
      return;
    }

    try {
      this.logger.log(`Creating collection "${name}" with multi-tenancy...`);
      await this.client.collections.create({
        name,
        vectorizers: vectors.none(),
        multiTenancy: {
          enabled: true,
          autoTenantCreation: true,
          autoTenantActivation: true,
        },
        properties,
      } as any);
      this.logger.log(`Collection "${name}" created`);
    } catch (err: any) {
      if (String(err?.message ?? '').toLowerCase().includes('already exists')) {
        this.logger.debug(`Collection "${name}" already exists (race condition)`);
        return;
      }
      throw err;
    }
  }

  // ─── Write ───────────────────────────────────────────────────────────────────

  async upsertDocumentMetadata(
    orgId: string | null,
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
    await this.deleteDocumentMetadata(orgId, docId);

    const collection = await this.getDocMetaCollection(orgId);
    await collection.data.insert({
      properties: {
        docId,
        docName,
        description:      description      ?? '',
        tags:             tags             ?? [],
        documentType:     documentType     ?? '',
        detectedLanguage: detectedLanguage ?? '',
        userId,
        isPublic,
        allowedRoles:     allowedRoles     ?? [],
        ingestedAt:       new Date(),
      },
      vectors: vector,
      id: uuidv4(),
    } as any);

    this.logger.debug(`Upserted ${DOCUMENTS_COLLECTION} entry for docId: ${docId}`);
  }

  async deleteDocumentMetadata(orgId: string | null, docId: string): Promise<void> {
    try {
      const collection = await this.getDocMetaCollection(orgId);
      await collection.data.deleteMany(
        collection.filter.byProperty('docId').equal(docId),
      );
    } catch (err) {
      this.logger.warn(
        `deleteDocumentMetadata: ${(err as Error).message} (docId=${docId})`,
      );
    }
  }

  async addParentAndChildChunks(
    orgId: string | null,
    docId: string,
    filename: string,
    parentChunks: ParentChunk[],
    embeddedChildren: EmbeddedChildChunk[],
    extractor: string,
    ingestedAt: string,
  ): Promise<void> {
    if (parentChunks.length === 0) return;

    const parentCollection = await this.getParentCollection(orgId);
    const childCollection = await this.getChildCollection(orgId);

    // Assign stable UUIDs to every parent chunk upfront
    const parentIds: string[] = parentChunks.map(() => uuidv4());

    // Store parent chunks (no vectors)
    const parentObjects = parentChunks.map((p, i) => ({
      properties: {
        docId,
        filename,
        content:    p.content,
        pageNumber: p.pageNumber,
        pageEnd:    p.pageEnd,
        chunkIndex: p.chunkIndex,
        extractor,
        ingestedAt: new Date(ingestedAt),
      },
      id: parentIds[i],
    }));

    for (let i = 0; i < parentObjects.length; i += BATCH_SIZE) {
      const batch = parentObjects.slice(i, i + BATCH_SIZE);
      const res = await parentCollection.data.insertMany(batch as any);
      if (res.hasErrors) {
        this.logger.error(`Parent chunk batch insert errors: ${JSON.stringify(res.errors)}`);
      }
    }

    // Store child chunks (with vectors), linking each to its parent UUID
    const childObjects = embeddedChildren.map((c) => ({
      properties: {
        docId,
        parentChunkId:    parentIds[c.parentChunkIndex],
        content:          c.content,
        pageNumber:       c.pageNumber,
        chunkIndex:       c.chunkIndex,
        parentChunkIndex: c.parentChunkIndex,
      },
      vectors: c.vector,
      id: uuidv4(),
    }));

    for (let i = 0; i < childObjects.length; i += BATCH_SIZE) {
      const batch = childObjects.slice(i, i + BATCH_SIZE);
      const res = await childCollection.data.insertMany(batch as any);
      if (res.hasErrors) {
        this.logger.error(`Child chunk batch insert errors: ${JSON.stringify(res.errors)}`);
      }
    }

    this.logger.debug(
      `Stored ${parentChunks.length} parent + ${embeddedChildren.length} child chunks for docId: ${docId}`,
    );
  }

  // ─── Document search ────────────────────────────────────────────────────────

  async searchDocumentMetadataByBm25(
    orgId: string | null,
    q: string,
    where: any | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const collection = await this.getDocMetaCollection(orgId);
    const result = await collection.query.bm25(q, {
      queryProperties: ['docName', 'description', 'tags', 'documentType'],
      limit,
      filters: where,
      returnMetadata: ['score'],
    });
    return result.objects.map((o) => ({
      ...o.properties,
      _additional: { score: o.metadata?.score ?? 0 },
    }));
  }

  async searchDocumentMetadataByDocName(
    orgId: string | null,
    q: string,
    where: any | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const collection = await this.getDocMetaCollection(orgId);
    const nameFilter = collection.filter.byProperty('docName').like(`*${q}*`);
    const combinedFilter = where ? Filters.and(where, nameFilter) : nameFilter;
    const result = await collection.query.fetchObjects({
      limit,
      filters: combinedFilter,
    });
    return result.objects.map((o) => ({
      ...o.properties,
      _additional: { score: 0 },
    }));
  }

  async searchDocumentMetadataByHybrid(
    orgId: string | null,
    q: string,
    vector: number[] | undefined,
    where: any | undefined,
    alpha: number,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const collection = await this.getDocMetaCollection(orgId);
    const result = await collection.query.hybrid(q, {
      vector,
      alpha,
      queryProperties: ['docName^2', 'description', 'tags^1.5', 'documentType'],
      limit,
      filters: where,
      fusionType: 'RelativeScore',
      returnMetadata: ['score'],
    } as any);
    return result.objects.map((o) => ({
      ...o.properties,
      _additional: { score: o.metadata?.score ?? 0 },
    }));
  }

  async fetchAllDocumentMetadata(
    orgId: string | null,
    where: any | undefined,
    limit: number,
  ): Promise<Record<string, unknown>[]> {
    const collection = await this.getDocMetaCollection(orgId);
    const result = await collection.query.fetchObjects({
      limit,
      filters: where,
    });
    return result.objects.map((o) => ({
      ...o.properties,
      _additional: { score: 0 },
    }));
  }

  // ─── Child chunk search ─────────────────────────────────────────────────────

  async searchChildChunksByDocIds(
    orgId: string | null,
    q: string,
    vector: number[] | undefined,
    docIds: string[],
    limit: number,
  ): Promise<Array<{ docId: string; content: string; pageNumber: number; score: number }>> {
    if (docIds.length === 0) return [];

    const collection = await this.getChildCollection(orgId);
    const docFilter = docIds.length === 1
      ? collection.filter.byProperty('docId').equal(docIds[0])
      : Filters.or(...docIds.map((id) => collection.filter.byProperty('docId').equal(id)));

    const result = await collection.query.hybrid(q, {
      vector,
      alpha: 0.55,
      limit,
      filters: docFilter,
      returnMetadata: ['score'],
    } as any);

    return result.objects.map((o) => ({
      docId:      (o.properties as any).docId ?? '',
      content:    (o.properties as any).content ?? '',
      pageNumber: (o.properties as any).pageNumber ?? 0,
      score:      o.metadata?.score ?? 0,
    }));
  }

  // ─── Main RAG search (child→parent retrieval) ──────────────────────────────

  async search(
    orgId: string | null,
    queryText: string,
    queryVector: number[],
    topK: number,
    allowedFileIds: string[],
    docId?: string,
  ): Promise<SearchResult[]> {
    if (allowedFileIds.length === 0) return [];

    this.logger.debug(
      `[SOURCE_TRACE] weaviate.search START — query="${queryText.slice(0, 80)}" topK=${topK} allowedDocs=${allowedFileIds.length} scopedDocId=${docId ?? 'none'}`,
    );

    // ── Step 1: search child chunks ───────────────────────────────────────────
    const childCollection = await this.getChildCollection(orgId);

    const accessFilter = allowedFileIds.length === 1
      ? childCollection.filter.byProperty('docId').equal(allowedFileIds[0])
      : Filters.or(...allowedFileIds.map((id) => childCollection.filter.byProperty('docId').equal(id)));

    const whereFilter = docId
      ? Filters.and(accessFilter, childCollection.filter.byProperty('docId').equal(docId))
      : accessFilter;

    const childResult = await childCollection.query.hybrid(queryText, {
      vector: queryVector,
      alpha: 0.55,
      limit: this.config.topKChildSearch,
      filters: whereFilter,
      returnMetadata: ['score'],
    } as any);

    const childHits = childResult.objects;

    this.logger.debug(
      `[SOURCE_TRACE] weaviate child search returned ${childHits.length} hit(s)`,
    );
    if (childHits.length > 0) {
      childHits.forEach((h, i) => {
        const props = h.properties as any;
        this.logger.log(
          `[SOURCE_TRACE]   child[${i}] parentChunkId=${props.parentChunkId} page=${props.pageNumber} score=${Number(h.metadata?.score ?? 0).toFixed(4)}`,
        );
      });
    }

    if (childHits.length === 0) return [];

    // ── Step 2: collect unique parent IDs, keeping best child score + info per parent
    const parentScoreMap = new Map<string, number>();
    const parentChildInfoMap = new Map<string, { pageNumber: number; content: string }>();
    for (const hit of childHits) {
      const props = hit.properties as any;
      const pid: string = props.parentChunkId;
      const score: number = Number(hit.metadata?.score ?? 0);
      if (!parentScoreMap.has(pid) || score > parentScoreMap.get(pid)!) {
        parentScoreMap.set(pid, score);
        parentChildInfoMap.set(pid, {
          pageNumber: props.pageNumber ?? 0,
          content: props.content ?? '',
        });
      }
    }

    // Sort parent IDs by descending best child score, take topK
    const rankedParentIds = [...parentScoreMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK)
      .map(([id]) => id);

    this.logger.debug(
      `[SOURCE_TRACE] ${parentScoreMap.size} unique parent(s) from child hits → capped to ${rankedParentIds.length} (topK=${topK})`,
    );
    rankedParentIds.forEach((pid, i) => {
      this.logger.log(
        `[SOURCE_TRACE]   ranked parent[${i}] id=${pid} bestChildScore=${Number(parentScoreMap.get(pid) ?? 0).toFixed(4)}`,
      );
    });

    // ── Step 3: fetch parent chunks by UUID ───────────────────────────────────
    const parentCollection = await this.getParentCollection(orgId);
    const parentFilter = Filters.or(
      ...rankedParentIds.map((id) => parentCollection.filter.byId().equal(id)),
    );
    const parentResult = await parentCollection.query.fetchObjects({
      filters: parentFilter,
      limit: rankedParentIds.length,
    });
    const parentMap = new Map(parentResult.objects.map((o) => [o.uuid, o]));

    // ── Step 4: assemble results ──────────────────────────────────────────────
    const results: SearchResult[] = [];

    for (let i = 0; i < rankedParentIds.length; i++) {
      const pid = rankedParentIds[i];
      const obj = parentMap.get(pid);
      if (!obj) {
        this.logger.debug(`[SOURCE_TRACE]   parent[${i}] id=${pid} — fetch returned null, skipping`);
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
          ingestedAt: props.ingestedAt ? String(props.ingestedAt) : '',
        },
        score: parentScoreMap.get(pid) ?? 0,
        childPageNumber: childInfo?.pageNumber ?? props.pageNumber ?? 0,
        highlightText:   childInfo?.content ?? '',
      });
    }

    this.logger.debug(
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

  async deleteByDocId(orgId: string | null, docId: string): Promise<void> {
    const collections = [
      await this.getChildCollection(orgId).catch(() => null),
      await this.getParentCollection(orgId).catch(() => null),
      await this.getDocMetaCollection(orgId).catch(() => null),
    ];

    for (const collection of collections) {
      if (!collection) continue;
      try {
        await collection.data.deleteMany(
          collection.filter.byProperty('docId').equal(docId),
        );
      } catch (err: any) {
        this.logger.warn(
          `deleteByDocId: error for docId ${docId} — ${(err as Error).message}`,
        );
      }
    }

    this.logger.debug(`Deleted all chunks for docId: ${docId}`);
  }

  // ─── Utility ─────────────────────────────────────────────────────────────────

  async listDocuments(orgId: string | null): Promise<{ docId: string; filename: string; ingestedAt: string }[]> {
    const collection = await this.getParentCollection(orgId);
    const result = await collection.query.fetchObjects({ limit: 1000 });

    const seen = new Set<string>();
    return result.objects
      .filter((obj) => {
        const docId = (obj.properties as any).docId;
        if (seen.has(docId)) return false;
        seen.add(docId);
        return true;
      })
      .map((obj) => {
        const props = obj.properties as any;
        return {
          docId:      props.docId,
          filename:   props.filename,
          ingestedAt: props.ingestedAt ? String(props.ingestedAt) : '',
        };
      });
  }

  async countByDocId(orgId: string | null, docId: string): Promise<number> {
    const collection = await this.getChildCollection(orgId);
    const result = await collection.query.fetchObjects({
      filters: collection.filter.byProperty('docId').equal(docId),
      limit: 10000,
    });
    return result.objects.length;
  }

  /** Returns a filter builder scoped to Doc_documents for external filter construction. */
  getDocMetaFilter(orgId: string | null) {
    const collection = this.client.collections.get(DOCUMENTS_COLLECTION);
    return collection.filter;
  }

  /** Expose client for migration scripts. */
  getClient(): WeaviateClient {
    return this.client;
  }
}
