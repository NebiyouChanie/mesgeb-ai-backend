import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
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
  /** fileId of the source document — used by the UI to fetch the original image. */
  fileId: string;
  pages: {
    pageNumber: number;
    rawTranscription: string;
    confirmedTranscription: string | null;
    status: 'pending' | 'confirmed';
  }[];
}

export interface TrainingExample {
  documentId: string;
  pageNumber: number;
  /** Raw VLM output — contains [HAND_WRITTEN: …] markers. */
  rawTranscription: string;
  /** Reviewer-verified clean transcription. */
  confirmedTranscription: string;
  confirmedAt: Date;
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
    orgId: string | null = null,
  ): Promise<void> {
    const records = pages.map((page) =>
      this.reviewRepo.create({
        documentId,
        orgId,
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
  async getPendingQueue(orgId: string | null): Promise<HitlQueueItem[]> {
    const qb = this.reviewRepo
      .createQueryBuilder('r')
      .select('r.documentId', 'documentId')
      .addSelect('COUNT(*)', 'pageCount')
      .addSelect('MIN(r.createdAt)', 'createdAt')
      .where('r.status = :status', { status: 'pending' });

    if (orgId) {
      qb.andWhere('r.orgId = :orgId', { orgId });
    } else {
      qb.andWhere('r.orgId IS NULL');
    }

    const rows = await qb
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
   * Returns all review pages for a document plus the fileId of the source file
   * so the review UI can fetch the original image for side-by-side display.
   */
  async getReviewForDocument(
    documentId: string,
    fileId: string,
  ): Promise<HitlDocumentReview> {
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
      fileId,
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

    const correctionMap = new Map(
      corrections.map((c) => [c.pageNumber, c.confirmedText]),
    );

    for (const review of reviews) {
      const corrected = correctionMap.get(review.pageNumber);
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
   * Exports all confirmed review pairs as labeled training examples.
   * Each record pairs the raw VLM output (with [HAND_WRITTEN:] markers) against
   * the human-verified clean transcription — ready for fine-tuning.
   *
   * Pass a documentId to export one document; omit it for the full dataset.
   */
  async getTrainingData(orgId: string | null, documentId?: string): Promise<TrainingExample[]> {
    const qb = this.reviewRepo
      .createQueryBuilder('r')
      .where('r.status = :status', { status: 'confirmed' })
      .andWhere('r.confirmedTranscription IS NOT NULL');

    if (orgId) {
      qb.andWhere('r.orgId = :orgId', { orgId });
    } else {
      qb.andWhere('r.orgId IS NULL');
    }

    qb.orderBy('r.documentId').addOrderBy('r.pageNumber');

    if (documentId) {
      qb.andWhere('r.documentId = :documentId', { documentId });
    }

    const records = await qb.getMany();

    return records.map((r) => ({
      documentId: r.documentId,
      pageNumber: r.pageNumber,
      rawTranscription: r.rawTranscription,
      confirmedTranscription: r.confirmedTranscription!,
      confirmedAt: r.updatedAt,
    }));
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private stripHandwrittenMarkers(text: string): string {
    return text.replace(/\[HAND_WRITTEN:\s*(.*?)\]/gi, '$1').trim();
  }
}
