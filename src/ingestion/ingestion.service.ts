import { Injectable, Logger } from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { ExtractorFactory } from './extractor/extractor.factory';
import { CleanerService } from './cleaner.service';
import { FidelCorrectionService } from './fidel-correction.service';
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
  /** Which chunking path was taken: 'narrative' | 'record_regex:<pattern>' | 'record_llm' */
  chunkingStrategy: string;
  /** Number of records detected by structure detector, or null for narrative. */
  recordCount: number | null;
  /** Total embedding tokens consumed for this document. */
  embeddingTokensUsed: number;
  /** Full cleaned text (all pages joined). Available for small-file inline injection. */
  fullCleanedText: string;
}

@Injectable()
export class IngestionService {
  private readonly logger = new Logger(IngestionService.name);

  constructor(
    private readonly extractorFactory: ExtractorFactory,
    private readonly cleaner: CleanerService,
    private readonly fidelCorrection: FidelCorrectionService,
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
    ingestionMethod: 'auto' | 'vlm' = 'auto',
    orgId?: string | null,
  ): Promise<IngestResult> {
    return this.ingestToDocId(documentId, filePath, originalFilename, onProgress, ingestionMethod, orgId);
  }

  /**
   * After correcting the full joined text, split it back into per-page content.
   * Fidel correction is a 1:1 char substitution so character counts are
   * identical — we slice the corrected text at the same offsets as the originals.
   */
  private redistributeCorrection(
    pages: { pageNumber: number; content: string }[],
    correctedText: string,
  ): { pageNumber: number; content: string }[] {
    const result: { pageNumber: number; content: string }[] = [];
    let offset = 0;
    for (const page of pages) {
      // +1 for the '\n' separator used in join('\n')
      const len = page.content.length;
      result.push({
        pageNumber: page.pageNumber,
        content: correctedText.slice(offset, offset + len),
      });
      offset += len + 1; // +1 for '\n' separator
    }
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

  /**
   * Runs ONLY the extraction step (no clean/chunk/embed/store).
   * Used by the ingestion worker to check for handwritten content before
   * deciding whether to route to HITL or proceed directly.
   */
  async extractOnly(
    filePath: string,
    originalFilename: string,
    ingestionMethod: 'auto' | 'vlm' = 'auto',
  ): Promise<import('./extractor/extractor.interface').ExtractedPage[]> {
    const mimeType = this.getMimeType(originalFilename);
    const extractor = await this.extractorFactory.getExtractor(filePath, mimeType, ingestionMethod);
    return extractor.extract(filePath, mimeType);
  }

  /**
   * Runs the ingestion pipeline from pre-extracted (and HITL-confirmed) pages.
   * Skips the extraction step — starts at clean → chunk → embed → store.
   * Called by HitlController after the reviewer confirms the transcription.
   */
  async ingestFromPages(
    docId: string,
    originalFilename: string,
    pages: { pageNumber: number; content: string }[],
    onProgress?: (progress: number, message: string) => void,
    orgId?: string | null,
  ): Promise<IngestResult> {
    const report = (progress: number, message: string) => {
      this.logger.debug(`[${docId}] ${progress}% — ${message}`);
      onProgress?.(progress, message);
    };

    // Apply Fidel correction for Power Geez shifted PDFs (auto-detected + validated)
    const fullRawText = pages.map((p) => p.content).join('\n');
    const correctedText = this.fidelCorrection.correctIfNeeded(fullRawText);
    const correctedPages =
      correctedText !== fullRawText
        ? this.redistributeCorrection(pages, correctedText)
        : pages;

    report(20, 'Cleaning text…');
    const cleanedPages = correctedPages
      .map((page) => ({
        pageNumber: page.pageNumber,
        content: this.cleaner.clean(page.content),
      }))
      .filter((page) => page.content.length > 20);

    report(35, 'Analyzing structure…');
    const { parentChunks, childChunks, strategy, recordCount } = await this.chunker.chunkPages(cleanedPages);
    if (parentChunks.length === 0) {
      throw new Error('No content extracted from document after HITL review. Is the confirmed text empty?');
    }

    report(50, 'Processing file…');
    const { chunks: embeddedChildren, tokensUsed } = await this.embedder.embedChunks(childChunks);

    report(80, 'Reading the file…');
    const ingestedAt = new Date().toISOString();
    // Replace any prior vectors for this doc (e.g. partial writes) so retrieval matches latest text.
    await this.weaviate.deleteByDocId(orgId ?? null, docId);
    await this.weaviate.addParentAndChildChunks(
      orgId ?? null,
      docId,
      originalFilename,
      parentChunks,
      embeddedChildren,
      'vlm+hitl',
      ingestedAt,
    );

    report(100, 'Reading the file…');
    this.logger.log(
      `HITL ingestion complete: ${originalFilename} → ${parentChunks.length} parent, ${childChunks.length} child chunks (${strategy}, ~${tokensUsed} tokens)`,
    );

    const extractedPreview = cleanedPages
      .map((p) => p.content)
      .join(' ')
      .slice(0, 2000);

    const fullCleanedText = cleanedPages.map((p) => p.content).join('\n');

    return {
      docId,
      filename: originalFilename,
      pages: pages.length,
      chunkCount: childChunks.length,
      extractor: 'vlm+hitl',
      extractedPreview,
      chunkingStrategy: strategy,
      recordCount,
      embeddingTokensUsed: tokensUsed,
      fullCleanedText,
    };
  }

  private async ingestToDocId(
    docId: string,
    filePath: string,
    originalFilename: string,
    onProgress?: (progress: number, message: string) => void,
    ingestionMethod: 'auto' | 'vlm' = 'auto',
    orgId?: string | null,
  ): Promise<IngestResult> {
    const mimeType = this.getMimeType(originalFilename)
    const report = (progress: number, message: string) => {
      this.logger.debug(`[${docId}] ${progress}% — ${message}`);
      onProgress?.(progress, message);
    };

    this.logger.log(`Starting ingestion: ${originalFilename} (docId: ${docId})`);
    report(5, 'Processing file…');
    const extractor = await this.extractorFactory.getExtractor(filePath, mimeType, ingestionMethod);
    const rawPages = await extractor.extract(filePath, mimeType);

    const isLargeFile = rawPages.length > 20;
    const processingMsg = isLargeFile
      ? `Processing ${rawPages.length} pages — this may take a minute or two`
      : 'Processing file…';

    // Apply Fidel correction for Power Geez shifted PDFs (auto-detected + validated)
    const fullRawText = rawPages.map((p) => p.content).join('\n');
    const correctedText = this.fidelCorrection.correctIfNeeded(fullRawText);
    const extractedPages =
      correctedText !== fullRawText
        ? this.redistributeCorrection(rawPages, correctedText)
        : rawPages;

    report(20, processingMsg);
    const cleanedPages = extractedPages
      .map((page) => ({
        pageNumber: page.pageNumber,
        content: this.cleaner.clean(page.content),
      }))
      .filter((page) => page.content.length > 20);

    report(35, processingMsg);
    const { parentChunks, childChunks, strategy, recordCount } = await this.chunker.chunkPages(cleanedPages);
    if (parentChunks.length === 0) {
      throw new Error('No content extracted from document. Is the file empty or unreadable?');
    }

    report(50, processingMsg);
    let switchedToReading = false;
    const { chunks: embeddedChildren, tokensUsed } = await this.embedder.embedChunks(
      childChunks,
      50,
      (done, total) => {
        if (!switchedToReading && done / total >= 0.6) {
          switchedToReading = true;
          report(50 + Math.round((done / total) * 30), 'Reading the file…');
        }
      },
    );

    report(80, 'Reading the file…');
    const ingestedAt = new Date().toISOString();
    await this.weaviate.addParentAndChildChunks(
      orgId ?? null,
      docId,
      originalFilename,
      parentChunks,
      embeddedChildren,
      extractor.name,
      ingestedAt,
    );

    report(100, 'Reading the file…');
    this.logger.log(
      `Ingestion complete: ${originalFilename} → ${parentChunks.length} parent, ${childChunks.length} child chunks stored (${strategy}, ~${tokensUsed} tokens)`,
    );

    const extractedPreview = cleanedPages
      .map((p) => p.content)
      .join(' ')
      .slice(0, 2000);

    const fullCleanedText = cleanedPages.map((p) => p.content).join('\n');

    return {
      docId,
      filename: originalFilename,
      pages: rawPages.length,
      chunkCount: childChunks.length,
      extractor: extractor.name,
      extractedPreview,
      chunkingStrategy: strategy,
      recordCount,
      embeddingTokensUsed: tokensUsed,
      fullCleanedText,
    };
  }
}
