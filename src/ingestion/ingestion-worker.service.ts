import { Inject, Injectable, Logger, OnModuleInit, OnApplicationShutdown, forwardRef } from '@nestjs/common';
import { SystemMessage, HumanMessage } from '@langchain/core/messages';
import { DocumentService } from '../documents/document.service';
import { FileService } from '../files/file.service';
import { IngestionService } from './ingestion.service';
import { LangchainService } from '../shared/llm/langchain.service';
import { LangfuseService } from '../shared/langfuse/langfuse.service';
import { HitlService } from '../hitl/hitl.service';

@Injectable()
export class IngestionWorkerService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(IngestionWorkerService.name);
  private pollTimer: ReturnType<typeof setInterval>;

  constructor(
    @Inject(forwardRef(() => DocumentService))
    private readonly docService: DocumentService,
    private readonly fileService: FileService,
    private readonly ingestionService: IngestionService,
    private readonly langchain: LangchainService,
    private readonly langfuseService: LangfuseService,
    @Inject(forwardRef(() => HitlService))
    private readonly hitlService: HitlService,
  ) {}

  onModuleInit(): void {
    this.pollTimer = setInterval(() => this.processNextPendingDocument(), 5_000);
  }

  onApplicationShutdown(): void {
    clearInterval(this.pollTimer);
    this.logger.log('Ingestion worker stopped');
  }

  private async processNextPendingDocument(): Promise<void> {
    const doc = await this.docService.claimNextPending();
    if (!doc) return;

    this.logger.log(`Processing document ${doc.id}: ${doc.docName}`);

    try {
      const file = await this.fileService.getById(doc.fileId);
      if (!file) throw new Error(`File record not found for document ${doc.id}`);

      const filePath = this.fileService.getStoragePath(file.id);

      // ── Step 1: Extract only ──────────────────────────────────────────────
      await this.docService.updateIngestionProgress(doc.id, 5, 'Extracting text');
      const rawPages = await this.ingestionService.extractOnly(filePath, doc.docName, doc.ingestionMethod);

      // ── Step 2: HITL gate — any handwritten content? ──────────────────────
      const hasHandwriting = rawPages.some((p) => p.hasHandwriting);

      if (hasHandwriting) {
        this.logger.log(
          `Document ${doc.id} contains handwriting — routing to HITL review`,
        );
        await this.hitlService.createReviewsForDocument(doc.id, rawPages, doc.orgId);
        await this.docService.markPendingReview(doc.id);
        return; // Stop here; the HITL controller resumes ingestion after review
      }

      // ── Step 3: No handwriting — run the rest of the pipeline ────────────
      const result = await this.ingestionService.ingestFromPages(
        doc.id,
        doc.docName,
        rawPages,
        (progress, message) =>
          this.docService.updateIngestionProgress(doc.id, progress, message),
        doc.orgId,
      );

      await this.docService.markIngested(doc.id, result.chunkCount, result.chunkingStrategy, result.recordCount, result.embeddingTokensUsed);
      this.logger.log(`Document ${doc.id} ingested: ${result.chunkCount} chunks`);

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
   * Public so HitlController can also trigger this after HITL confirm.
   */
  autoAnalyzeAsync(docId: string, textPreview: string): void {
    const trace = this.langfuseService.createIngestionTrace(docId, 'auto-analysis');
    const handler = this.langfuseService.getCallbackHandler(trace, 'auto-analyze');

    const llm = this.langchain.getDefaultModel();
    llm
      .invoke(
        [
          new SystemMessage(
            'You are a document analysis assistant. Given a document excerpt, return a JSON object with:\n' +
            '- "tags": array of 3–5 concise lowercase tags (single words or hyphenated phrases)\n' +
            '- "description": one clear sentence summarising what the document is about\n' +
            '- "documentType": one of letter|contract|report|invoice|memo|proposal|policy|cv|other\n' +
            '- "detectedLanguage": language code(s) of the document text, e.g. "en", "am", "fr", "am+en" for mixed\n\n' +
            'Return ONLY valid JSON. No markdown fences, no explanation.',
          ),
          new HumanMessage(textPreview),
        ],
        { callbacks: [handler] },
      )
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
      )
      .finally(() => this.langfuseService.flush());
  }
}
