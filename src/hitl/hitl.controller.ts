import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { HitlService } from './hitl.service';
import { IngestionService } from '../ingestion/ingestion.service';
import { IngestionWorkerService } from '../ingestion/ingestion-worker.service';
import { DocumentService } from '../documents/document.service';
import { ConfirmReviewDto } from './dto/confirm-review.dto';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';

/**
 * REST surface for the Human-in-the-Loop (HITL) review workflow.
 *
 * GET  /hitl/queue                     — documents awaiting human review
 * GET  /hitl/training-data             — labeled correction pairs for fine-tuning
 * GET  /hitl/:documentId               — transcription + fileId for one document
 * POST /hitl/:documentId/confirm       — submit corrections and trigger ingestion
 */
@RequirePermission(Permission.MANAGE_HITL)
@Controller('hitl')
export class HitlController {
  private readonly logger = new Logger(HitlController.name);

  constructor(
    private readonly hitlService: HitlService,
    private readonly ingestionService: IngestionService,
    private readonly ingestionWorker: IngestionWorkerService,
    private readonly documentService: DocumentService,
  ) {}

  /** Returns all documents that have at least one page still pending review. */
  @Get('queue')
  async getQueue(@GetAuth() auth: AuthInfo) {
    return this.hitlService.getPendingQueue(auth.orgId);
  }

  /**
   * Exports all confirmed review pairs as labeled training examples.
   * Optional ?documentId=<id> to filter to a single document.
   */
  @Get('training-data')
  async getTrainingData(@GetAuth() auth: AuthInfo, @Query('documentId') documentId?: string) {
    return this.hitlService.getTrainingData(auth.orgId, documentId);
  }

  /**
   * Returns the raw VLM transcription (with [HAND_WRITTEN: …] markers) for every
   * page of the document, plus the fileId so the review UI can fetch the original
   * image via GET /files/:fileId for side-by-side display.
   */
  @Get(':documentId')
  async getDocumentReview(
    @Param('documentId') documentId: string,
    @GetAuth() auth: AuthInfo,
  ) {
    const doc = await this.documentService
      .getById(documentId, auth.userId, auth.orgId)
      .catch(() => {
        throw new NotFoundException(`Document ${documentId} not found`);
      });

    return this.hitlService.getReviewForDocument(documentId, doc.fileId);
  }

  /**
   * Accepts the reviewer's corrections and resumes the ingestion pipeline.
   *
   * Pages omitted from the payload default to the AI transcription with
   * [HAND_WRITTEN:] markers stripped.
   * On success: pending_review → ingested.
   */
  @Post(':documentId/confirm')
  async confirm(
    @Param('documentId') documentId: string,
    @Body() dto: ConfirmReviewDto,
    @GetAuth() auth: AuthInfo,
  ) {
    const doc = await this.documentService
      .getById(documentId, auth.userId, auth.orgId)
      .catch(() => {
        throw new NotFoundException(`Document ${documentId} not found`);
      });

    if (doc.ingestionStatus !== 'pending_review') {
      throw new NotFoundException(
        `Document ${documentId} is not in pending_review state (current: ${doc.ingestionStatus})`,
      );
    }

    this.logger.log(
      `HITL confirm received for document ${documentId} by user ${auth.userId}`,
    );

    // 1. Apply corrections → confirmed pages
    const confirmedPages = await this.hitlService.applyCorrectionsAndConfirm(
      documentId,
      dto.pages ?? [],
    );

    // 2. Resume ingestion from confirmed pages
    await this.documentService.updateIngestionProgress(
      documentId,
      20,
      'HITL confirmed — resuming ingestion',
    );

    const result = await this.ingestionService.ingestFromPages(
      documentId,
      doc.docName,
      confirmedPages,
      (progress, message) =>
        this.documentService.updateIngestionProgress(documentId, progress, message),
      auth.orgId,
    );

    await this.documentService.markIngested(documentId, result.chunkCount, result.chunkingStrategy, result.recordCount, result.embeddingTokensUsed);

    this.logger.log(
      `Document ${documentId} ingested after HITL review: ${result.chunkCount} chunks`,
    );

    // 3. Auto-analysis — fire-and-forget, same as the non-HITL path
    if (result.extractedPreview) {
      this.ingestionWorker.autoAnalyzeAsync(documentId, result.extractedPreview, auth.orgId);
    }

    return {
      documentId,
      chunkCount: result.chunkCount,
      message: `Document "${doc.docName}" successfully reviewed and ingested into ${result.chunkCount} chunks`,
    };
  }
}
