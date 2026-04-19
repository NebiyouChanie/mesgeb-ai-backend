import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { HitlReviewEntity } from './entities/hitl-review.entity';
import { ExtractedPage } from '../ingestion/extractor/extractor.interface';
import { PageCorrectionDto } from './dto/confirm-review.dto';

export interface HitlQueueItem {
  documentId: string;
  pageCount: number;
  createdAt: Date;
}

export interface HitlDocumentReview {
  documentId: string;
  pages: {
    pageNumber: number;
    rawTranscription: string;
    confirmedTranscription: string | null;
    status: 'pending' | 'confirmed';
  }[];
}

@Injectable()
export class HitlService {
  private readonly logger = new Logger(HitlService.name);

  constructor(
    @InjectRepository(HitlReviewEntity)
    private readonly reviewRepo: Repository<HitlReviewEntity>,
  ) {}

  /**
   * Creates one HitlReviewEntity per page for the given document.
   * Called by IngestionWorkerService when handwritten fields are detected.
   */
  async createReviewsForDocument(
    documentId: string,
    pages: ExtractedPage[],
  ): Promise<void> {
    const records = pages.map((page) =>
      this.reviewRepo.create({
        documentId,
        pageNumber: page.pageNumber,
        rawTranscription: page.content,
        status: 'pending',
      }),
    );
    await this.reviewRepo.save(records);
    this.logger.log(
      `Created ${records.length} HITL review records for document ${documentId}`,
    );
  }

  /**
   * Returns a list of document IDs that have at least one pending review page.
   */
  async getPendingQueue(): Promise<HitlQueueItem[]> {
    const rows = await this.reviewRepo
      .createQueryBuilder('r')
      .select('r.documentId', 'documentId')
      .addSelect('COUNT(*)', 'pageCount')
      .addSelect('MIN(r.createdAt)', 'createdAt')
      .where('r.status = :status', { status: 'pending' })
      .groupBy('r.documentId')
      .orderBy('MIN(r.createdAt)', 'ASC')
      .getRawMany<{ documentId: string; pageCount: string; createdAt: string }>();

    return rows.map((r) => ({
      documentId: r.documentId,
      pageCount: parseInt(r.pageCount, 10),
      createdAt: new Date(r.createdAt),
    }));
  }

  /**
   * Returns all review pages for a document (for the side-by-side review UI).
   */
  async getReviewForDocument(documentId: string): Promise<HitlDocumentReview> {
    const reviews = await this.reviewRepo.find({
      where: { documentId },
      order: { pageNumber: 'ASC' },
    });

    if (reviews.length === 0) {
      throw new NotFoundException(
        `No HITL review records found for document ${documentId}`,
      );
    }

    return {
      documentId,
      pages: reviews.map((r) => ({
        pageNumber: r.pageNumber,
        rawTranscription: r.rawTranscription,
        confirmedTranscription: r.confirmedTranscription,
        status: r.status,
      })),
    };
  }

  /**
   * Applies reviewer corrections to the stored records.
   * Pages not included in the corrections payload keep their AI transcription.
   * Returns the confirmed pages as ExtractedPage[] so the ingestion pipeline
   * can resume immediately after.
   */
  async applyCorrectionsAndConfirm(
    documentId: string,
    corrections: PageCorrectionDto[],
  ): Promise<ExtractedPage[]> {
    const reviews = await this.reviewRepo.find({
      where: { documentId },
      order: { pageNumber: 'ASC' },
    });

    if (reviews.length === 0) {
      throw new NotFoundException(
        `No HITL review records found for document ${documentId}`,
      );
    }

    // Build a map of corrections by page number for O(1) lookup
    const correctionMap = new Map(
      corrections.map((c) => [c.pageNumber, c.confirmedText]),
    );

    for (const review of reviews) {
      const corrected = correctionMap.get(review.pageNumber);
      // Use reviewer text if provided; fall back to AI transcription (minus markers)
      review.confirmedTranscription =
        corrected ?? this.stripHandwrittenMarkers(review.rawTranscription);
      review.status = 'confirmed';
    }

    await this.reviewRepo.save(reviews);
    this.logger.log(
      `HITL confirmed for document ${documentId}: ${reviews.length} pages`,
    );

    return reviews.map((r) => ({
      pageNumber: r.pageNumber,
      content: r.confirmedTranscription!,
    }));
  }

  /**
   * Saves a single field correction as a labeled training example.
   * Each entry is: the [HAND_WRITTEN: ai_value] marker + the verified correct text.
   * The training data lives in the review record itself (rawTranscription paired with
   * confirmedTranscription) and can be exported separately for fine-tuning.
   */
  async saveTrainingCorrections(
    documentId: string,
    corrections: PageCorrectionDto[],
  ): Promise<void> {
    // Training data is implicitly captured in confirmedTranscription vs rawTranscription.
    // This hook exists for future export / fine-tuning integrations.
    this.logger.debug(
      `Training corrections saved for ${documentId}: ${corrections.length} pages`,
    );
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /**
   * Strips [HAND_WRITTEN: …] markers, leaving only the AI-read value.
   * Used as a fallback when the reviewer accepts the AI transcription as-is.
   */
  private stripHandwrittenMarkers(text: string): string {
    return text.replace(/\[HAND_WRITTEN:\s*(.*?)\]/gi, '$1').trim();
  }
}
