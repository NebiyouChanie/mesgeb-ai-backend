import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

/**
 * One HITL review record per page of a document that contains handwritten fields.
 *
 * Lifecycle:
 *   pending   — created by the ingestion worker after VLM extraction detects
 *               [HAND_WRITTEN: …] markers; awaits human review.
 *   confirmed — the human reviewer has supplied the corrected transcription;
 *               the document is ready to resume the ingestion pipeline.
 */
@Entity('hitl_reviews')
export class HitlReviewEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  @Index()
  orgId: string | null;

  /** FK to documents.id — the parent document under review. */
  @Column()
  documentId: string;

  @Column({ type: 'int' })
  pageNumber: number;

  /**
   * Raw VLM output for this page.
   * Contains [HAND_WRITTEN: value] markers for every handwritten field.
   */
  @Column({ type: 'longtext' })
  rawTranscription: string;

  /**
   * Reviewer-confirmed transcription for this page.
   * Null until the reviewer submits corrections.
   * Handwritten markers are resolved to plain text here.
   */
  @Column({ type: 'longtext', nullable: true })
  confirmedTranscription: string | null;

  @Column({
    type: 'enum',
    enum: ['pending', 'confirmed'],
    default: 'pending',
  })
  status: 'pending' | 'confirmed';

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
