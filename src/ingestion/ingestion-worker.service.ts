import { Inject, Injectable, Logger, OnModuleInit, forwardRef } from '@nestjs/common';
import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { DocumentService } from '../documents/document.service';
import { FileService } from '../files/file.service';
import { IngestionService } from './ingestion.service';
import { LangchainService } from '../shared/llm/langchain.service';

@Injectable()
export class IngestionWorkerService implements OnModuleInit {
  private readonly logger = new Logger(IngestionWorkerService.name);

  constructor(
    @Inject(forwardRef(() => DocumentService))
    private readonly docService: DocumentService,
    private readonly fileService: FileService,
    private readonly ingestionService: IngestionService,
    private readonly langchain: LangchainService,
  ) {}

  onModuleInit(): void {
    setInterval(() => this.processNextPendingDocument(), 5_000);
  }

  private async processNextPendingDocument(): Promise<void> {
    const doc = await this.docService.claimNextPending();
    if (!doc) return;

    this.logger.log(`Ingesting document ${doc.id}: ${doc.docName}`);

    try {
      const file = await this.fileService.getById(doc.fileId);
      if (!file) throw new Error(`File record not found for document ${doc.id}`);

      const filePath = this.fileService.getStoragePath(file.id);

      const result = await this.ingestionService.ingestStoredDocument(
        doc.id,
        filePath,
        doc.docName,
        (progress, message) =>
          this.docService.updateIngestionProgress(doc.id, progress, message),
      );

      await this.docService.markIngested(doc.id, result.chunkCount);
      this.logger.log(`Document ${doc.id} ingested: ${result.chunkCount} chunks`);

      // Auto-analysis — best-effort, never blocks ingestion success
      if (result.extractedPreview) {
        this.autoAnalyzeAsync(doc.id, result.extractedPreview);
      }
    } catch (error) {
      this.logger.error(`Document ${doc.id} ingestion failed: ${(error as Error).message}`);
      await this.docService.markIngestionFailed(doc.id, (error as Error).message);
    }
  }

  /**
   * Fires a single non-blocking LLM call that returns tags, a description,
   * and the document type — all in one shot.
   *
   * Expected JSON shape:
   * {
   *   "tags": ["finance", "audit", "2024"],
   *   "description": "One-sentence summary of the document.",
   *   "documentType": "report"
   * }
   *
   * suggestedTags are stored for user review.
   * description and documentType are written directly if the user hasn't set them yet.
   */
  private autoAnalyzeAsync(docId: string, textPreview: string): void {
    const llm = this.langchain.getDefaultModel();
    llm
      .invoke([
        new SystemMessage(
          'You are a document analysis assistant. Given a document excerpt, return a JSON object with:\n' +
          '- "tags": array of 3–5 concise lowercase tags (single words or hyphenated phrases)\n' +
          '- "description": one clear sentence summarising what the document is about\n' +
          '- "documentType": one of letter|contract|report|invoice|memo|proposal|policy|cv|other\n' +
          '- "detectedLanguage": language code(s) of the document text, e.g. "en", "am", "fr", "am+en" for mixed\n\n' +
          'Return ONLY valid JSON. No markdown fences, no explanation.',
        ),
        new HumanMessage(textPreview),
      ])
      .then((response) => {
        const raw = typeof response.content === 'string' ? response.content : '';
        const match = raw.match(/\{[\s\S]*\}/);
        if (!match) return;

        const parsed: unknown = JSON.parse(match[0]);
        if (!parsed || typeof parsed !== 'object') return;

        const obj = parsed as Record<string, unknown>;

        const tags = Array.isArray(obj.tags)
          ? (obj.tags as unknown[])
              .filter((t): t is string => typeof t === 'string')
              .map((t) => t.trim().toLowerCase())
              .filter(Boolean)
          : [];

        const description =
          typeof obj.description === 'string' && obj.description.trim()
            ? obj.description.trim()
            : null;

        const VALID_TYPES = new Set([
          'letter', 'contract', 'report', 'invoice', 'memo',
          'proposal', 'policy', 'cv', 'other',
        ]);
        const documentType =
          typeof obj.documentType === 'string' && VALID_TYPES.has(obj.documentType.toLowerCase())
            ? obj.documentType.toLowerCase()
            : null;

        const detectedLanguage =
          typeof obj.detectedLanguage === 'string' && obj.detectedLanguage.trim()
            ? obj.detectedLanguage.trim().toLowerCase()
            : null;

        this.logger.debug(
          `Auto-analysis for ${docId}: tags=${JSON.stringify(tags)}, type=${documentType}, lang=${detectedLanguage}`,
        );

        return this.docService.saveAutoAnalysis(docId, {
          suggestedTags: tags,
          description,
          documentType,
          detectedLanguage,
        });
      })
      .catch((err: Error) =>
        this.logger.warn(`Auto-analysis failed for ${docId}: ${err.message}`),
      );
  }
}
