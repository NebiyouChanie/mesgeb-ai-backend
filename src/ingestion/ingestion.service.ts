import { Injectable, Logger } from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { ExtractorFactory } from './extractor/extractor.factory';
import { CleanerService } from './cleaner.service';
import { ChunkerService } from './chunker.service';
import { EmbedderService } from './embedder.service';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { DocumentAccessService } from '../documents/document-access.service';
import { AuthInfo } from '../auth/auth.types';

export interface IngestResult {
  docId: string;
  filename: string;
  pages: number;
  chunkCount: number;
  extractor: string;
}

@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly extractorFactory: ExtractorFactory,
    private readonly cleaner: CleanerService,
    private readonly chunker: ChunkerService,
    private readonly embedder: EmbedderService,
    private readonly weaviate: WeaviateService,
    private readonly documentAccess: DocumentAccessService,
  ) {}

  /**
   * Full ingestion pipeline:
   * file → extract → clean → chunk → embed → store → set access
   */
  async ingest(
    filePath: string,
    originalFilename: string,
    auth: AuthInfo,
    allowedRoles: string[],
    isPublic = false,
  ): Promise<IngestResult> {
    const docId = uuidv4();
    const mimeType = this.getMimeType(filePath);

    this.logger.log(`Starting ingestion: ${originalFilename} (docId: ${docId})`);

    // ── Step 1: Extract ──────────────────────────────────────────────────────
    const extractor = this.extractorFactory.getExtractor(filePath, mimeType);
    const rawPages = await extractor.extract(filePath);
    this.logger.debug(`Extracted ${rawPages.length} pages`);

    // ── Step 2: Clean ────────────────────────────────────────────────────────
    const cleanedPages = rawPages
      .map((page) => ({
        pageNumber: page.pageNumber,
        content: this.cleaner.clean(page.content),
      }))
      .filter((page) => page.content.length > 20); // skip empty or near-empty pages

    this.logger.debug(`${cleanedPages.length} pages after cleaning`);

    // ── Step 3: Chunk ────────────────────────────────────────────────────────
    const chunks = await this.chunker.chunkPages(cleanedPages);
    this.logger.debug(`Created ${chunks.length} chunks`);

    if (chunks.length === 0) {
      throw new Error('No content extracted from document. Is the file empty or unreadable?');
    }

    // ── Step 4: Embed ────────────────────────────────────────────────────────
    const embeddedChunks = await this.embedder.embedChunks(chunks);

    // ── Step 5: Store ────────────────────────────────────────────────────────
    const ingestedAt = new Date().toISOString();
    await this.weaviate.addChunks(
      embeddedChunks.map((chunk) => ({
        docId,
        filename: originalFilename,
        content: chunk.content,
        pageNumber: chunk.pageNumber,
        chunkIndex: chunk.chunkIndex,
        extractor: extractor.name,
        ingestedAt,
        vector: chunk.vector,
      })),
    );

    // ── Step 6: Set access ───────────────────────────────────────────────────
    await this.documentAccess.setAccess(docId, originalFilename, auth.userId, allowedRoles, isPublic);

    // ── Cleanup: delete temp file ────────────────────────────────────────────
    fs.unlinkSync(filePath);

    const result: IngestResult = {
      docId,
      filename: originalFilename,
      pages: rawPages.length,
      chunkCount: chunks.length,
      extractor: extractor.name,
    };

    this.logger.log(
      `Ingestion complete: ${originalFilename} → ${chunks.length} chunks stored`,
    );

    return result;
  }

  private getMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    const map: Record<string, string> = {
      '.pdf':  'application/pdf',
      '.txt':  'text/plain',
      '.md':   'text/markdown',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.png':  'image/png',
      '.jpg':  'image/jpeg',
      '.jpeg': 'image/jpeg',
    };
    return map[ext] ?? 'application/octet-stream';
  }
}
