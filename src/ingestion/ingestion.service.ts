import { Injectable, Logger } from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { ExtractorFactory } from './extractor/extractor.factory';
import { CleanerService } from './cleaner.service';
import { ChunkerService } from './chunker.service';
import { EmbedderService } from './embedder.service';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { AuthInfo } from '../auth/auth.types';

export interface IngestResult {
  docId: string;
  filename: string;
  pages: number;
  chunkCount: number;
  extractor: string;
  /** First 2 000 chars of cleaned text — used for auto-tag suggestion. */
  extractedPreview: string;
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
  ) {}

  /**
   * Full ingestion pipeline:
   * file → extract → clean → chunk → embed → store → set access
   */
  async ingest(
    filePath: string,
    originalFilename: string,
    _auth: AuthInfo,
    _allowedRoles: string[],
    _isPublic = false,
  ): Promise<IngestResult> {
    const docId = uuidv4();
    const result = await this.ingestToDocId(docId, filePath, originalFilename);

    // Legacy endpoint still owns temp file lifecycle
    fs.unlinkSync(filePath);
    return result;
  }

  async ingestStoredDocument(
    documentId: string,
    filePath: string,
    originalFilename: string,
    onProgress?: (progress: number, message: string) => void,
  ): Promise<IngestResult> {
    return this.ingestToDocId(documentId, filePath, originalFilename, onProgress);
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

  private async ingestToDocId(
    docId: string,
    filePath: string,
    originalFilename: string,
    onProgress?: (progress: number, message: string) => void,
  ): Promise<IngestResult> {
    const mimeType = this.getMimeType(originalFilename)
    const report = (progress: number, message: string) => {
      this.logger.debug(`[${docId}] ${progress}% — ${message}`);
      onProgress?.(progress, message);
    };

    this.logger.log(`Starting ingestion: ${originalFilename} (docId: ${docId})`);
    report(5, 'Extracting text');
    const extractor = await this.extractorFactory.getExtractor(filePath, mimeType);
    const rawPages = await extractor.extract(filePath, mimeType);

    report(20, 'Cleaning text');
    const cleanedPages = rawPages
      .map((page) => ({
        pageNumber: page.pageNumber,
        content: this.cleaner.clean(page.content),
      }))
      .filter((page) => page.content.length > 20);

    report(35, 'Chunking text');
    const chunks = await this.chunker.chunkPages(cleanedPages);
    if (chunks.length === 0) {
      throw new Error('No content extracted from document. Is the file empty or unreadable?');
    }

    report(50, `Embedding ${chunks.length} chunks`);
    const embeddedChunks = await this.embedder.embedChunks(chunks);

    report(80, `Storing ${chunks.length} chunks`);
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

    report(100, 'Done');
    this.logger.log(`Ingestion complete: ${originalFilename} → ${chunks.length} chunks stored`);

    const extractedPreview = cleanedPages
      .map((p) => p.content)
      .join(' ')
      .slice(0, 2000);

    return {
      docId,
      filename: originalFilename,
      pages: rawPages.length,
      chunkCount: chunks.length,
      extractor: extractor.name,
      extractedPreview,
    };
  }
}
