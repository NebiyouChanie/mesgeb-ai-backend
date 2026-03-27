import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import weaviate, { WeaviateClient } from 'weaviate-ts-client';
import { AppConfigService } from '../config/config.service';

export interface DocumentChunk {
  docId: string;
  filename: string;
  content: string;
  pageNumber: number;
  chunkIndex: number;
  extractor: string;
  ingestedAt: string;
}

export interface ChunkWithVector extends DocumentChunk {
  vector: number[];
}

export interface SearchResult {
  chunk: DocumentChunk;
  score: number;
}

const COLLECTION_NAME = 'DocumentChunk';

@Injectable()
export class WeaviateService implements OnModuleInit {
  private readonly logger = new Logger(WeaviateService.name);
  private client: WeaviateClient;

  constructor(private readonly config: AppConfigService) {}

  /**
   * OnModuleInit runs automatically when the module is loaded.
   * We use it to connect to Weaviate and ensure the schema exists.
   */
  async onModuleInit(): Promise<void> {
    this.client = weaviate.client({
      scheme: 'http',
      host: `${this.config.weaviateHost}:${this.config.weaviatePort}`,
    });

    await this.ensureCollectionExists();
    this.logger.log('Weaviate connected and schema ready');
  }

  /**
   * Creates the DocumentChunk collection if it does not exist yet.
   * Safe to call on every startup — it checks first.
   */
  private async ensureCollectionExists(): Promise<void> {
    try {
      // Check if the class already exists
      await this.client.schema.classGetter().withClassName(COLLECTION_NAME).do();
      this.logger.debug(`Collection "${COLLECTION_NAME}" already exists`);
    } catch {
      // Does not exist — create it
      this.logger.log(`Creating collection "${COLLECTION_NAME}"...`);

      await this.client.schema.classCreator().withClass({
        class: COLLECTION_NAME,
        vectorizer: 'none',   // we supply our own vectors
        properties: [
          { name: 'docId',      dataType: ['text']   },
          { name: 'filename',   dataType: ['text']   },
          { name: 'content',    dataType: ['text']   },
          { name: 'pageNumber', dataType: ['int']    },
          { name: 'chunkIndex', dataType: ['int']    },
          { name: 'extractor',  dataType: ['text']   },
          { name: 'ingestedAt', dataType: ['date']   },
        ],
      }).do();

      this.logger.log(`Collection "${COLLECTION_NAME}" created`);
    }
  }

  /**
   * Stores an array of chunks (each with its vector) into Weaviate.
   * Uses batch insertion for performance.
   */
  async addChunks(chunks: ChunkWithVector[]): Promise<void> {
    if (chunks.length === 0) return;

    const objects = chunks.map((chunk) => ({
      class: COLLECTION_NAME,
      vector: chunk.vector,
      properties: {
        docId:      chunk.docId,
        filename:   chunk.filename,
        content:    chunk.content,
        pageNumber: chunk.pageNumber,
        chunkIndex: chunk.chunkIndex,
        extractor:  chunk.extractor,
        ingestedAt: chunk.ingestedAt,
      },
    }));

    const result = await this.client.batch
      .objectsBatcher()
      .withObjects(...objects)
      .do();

    // Check for errors in the batch result
    const errors = result.filter((r) => r.result?.errors);
    if (errors.length > 0) {
      this.logger.error(`${errors.length} chunks failed to store`, errors);
    }

    this.logger.debug(`Stored ${chunks.length} chunks for docId: ${chunks[0].docId}`);
  }

  /**
   * Searches for the most similar chunks to the given query vector.
   * Optionally filters by docId to search within a specific document.
   */
  async search(
    queryVector: number[],
    topK: number,
    docId?: string,
  ): Promise<SearchResult[]> {
    let query = this.client.graphql
      .get()
      .withClassName(COLLECTION_NAME)
      .withNearVector({ vector: queryVector })
      .withLimit(topK)
      .withFields('docId filename content pageNumber chunkIndex extractor _additional { certainty }');

    // If docId is provided, filter to only that document's chunks
    if (docId) {
      query = query.withWhere({
        path: ['docId'],
        operator: 'Equal',
        valueText: docId,
      });
    }

    const result = await query.do();
    const raw = result?.data?.Get?.[COLLECTION_NAME] ?? [];

    return raw.map((item: any) => ({
      chunk: {
        docId:      item.docId,
        filename:   item.filename,
        content:    item.content,
        pageNumber: item.pageNumber,
        chunkIndex: item.chunkIndex,
        extractor:  item.extractor,
        ingestedAt: item.ingestedAt,
      },
      score: item._additional?.certainty ?? 0,
    }));
  }

  /**
   * Deletes all chunks belonging to a specific document.
   */
  async deleteByDocId(docId: string): Promise<void> {
    await this.client.batch
      .objectsBatchDeleter()
      .withClassName(COLLECTION_NAME)
      .withWhere({
        path: ['docId'],
        operator: 'Equal',
        valueText: docId,
      })
      .do();

    this.logger.debug(`Deleted all chunks for docId: ${docId}`);
  }

  /**
   * Returns a list of distinct documents (one entry per docId).
   */
  async listDocuments(): Promise<{ docId: string; filename: string; ingestedAt: string }[]> {
    const result = await this.client.graphql
      .get()
      .withClassName(COLLECTION_NAME)
      .withFields('docId filename ingestedAt')
      .withLimit(1000)
      .do();

    const raw = result?.data?.Get?.[COLLECTION_NAME] ?? [];

    // Deduplicate by docId — Weaviate returns one row per chunk
    const seen = new Set<string>();
    return raw
      .filter((item: any) => {
        if (seen.has(item.docId)) return false;
        seen.add(item.docId);
        return true;
      })
      .map((item: any) => ({
        docId:      item.docId,
        filename:   item.filename,
        ingestedAt: item.ingestedAt,
      }));
  }
}

