import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { HitlService } from './hitl.service';
import { IngestionService } from '../ingestion/ingestion.service';
import { DocumentService } from '../documents/document.service';
import { ConfirmReviewDto } from './dto/confirm-review.dto';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';

/**
 * REST surface for the Human-in-the-Loop (HITL) review workflow.
 *
 * GET  /hitl/queue              — list documents awaiting human review
 * GET  /hitl/:documentId        — get transcription + metadata for one document
 * POST /hitl/:documentId/confirm — submit corrections and trigger ingestion
 */
@Controller('hitl')
export class HitlController {
  private readonly logger = new Logger(HitlController.name);

  constructor(
    private readonly hitlService: HitlService,
    private readonly ingestionService: IngestionService,
    private readonly documentService: DocumentService,
  ) {}

  /** Returns all documents that have at least one page still pending review. */
  @Get('queue')
  async getQueue() {
    return this.hitlService.getPendingQueue();
  }

  /**
   * Returns the raw VLM transcription (with [HAND_WRITTEN: …] markers) for every
   * page of the document, so the reviewer can display them side by side with the
   * original image (served via GET /files/:fileId).
   */
  @Get(':documentId')
  async getDocumentReview(@Param('documentId') documentId: string) {
    return this.hitlService.getReviewForDocument(documentId);
  }

  /**
   * Accepts the reviewer's corrections and resumes the ingestion pipeline.
   *
   * The body must contain one entry per page (corrections for pages not included
   * default to the AI transcription with HAND_WRITTEN markers stripped).
   * On success the document status transitions: pending_review → ingested.
   */
  @Post(':documentId/confirm')
  async confirm(
    @Param('documentId') documentId: string,
    @Body() dto: ConfirmReviewDto,
    @GetAuth() auth: AuthInfo,
  ) {
    // Verify the document exists and belongs to the authenticated user
    const doc = await this.documentService
      .getById(documentId, auth.userId)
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

    // 1. Apply corrections → get confirmed pages
    const confirmedPages = await this.hitlService.applyCorrectionsAndConfirm(
      documentId,
      dto.pages ?? [],
    );

    // 2. Save training data (fire-and-forget)
    this.hitlService
      .saveTrainingCorrections(documentId, dto.pages ?? [])
      .catch((err: Error) =>
        this.logger.warn(`Training save failed for ${documentId}: ${err.message}`),
      );

    // 3. Resume ingestion from the confirmed pages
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
    );

    await this.documentService.markIngested(documentId, result.chunkCount);

    this.logger.log(
      `Document ${documentId} ingested after HITL review: ${result.chunkCount} chunks`,
    );

    return {
      documentId,
      chunkCount: result.chunkCount,
      message: `Document "${doc.docName}" successfully reviewed and ingested into ${result.chunkCount} chunks`,
    };
  }
}
