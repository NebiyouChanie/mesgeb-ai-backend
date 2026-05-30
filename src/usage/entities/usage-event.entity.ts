import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

export enum UsageEventType {
  CHAT = 'chat',
  SUMMARIZATION = 'summarization',
  FAITHFULNESS_CHECK = 'faithfulness_check',
  INGESTION_ANALYSIS = 'ingestion_analysis',
  VLM_EXTRACTION = 'vlm_extraction',
  EMBEDDING = 'embedding',
}

@Entity('usage_events')
@Index(['orgId', 'createdAt'])
export class UsageEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  orgId: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  userId: string | null;

  @Column({ type: 'enum', enum: UsageEventType })
  eventType: UsageEventType;

  /** 1 for chat interactions, 0 for background operations. */
  @Column({ type: 'int', default: 0 })
  creditsConsumed: number;

  @Column({ type: 'int', nullable: true })
  inputTokens: number | null;

  @Column({ type: 'int', nullable: true })
  outputTokens: number | null;

  @Column({ type: 'int', nullable: true })
  totalTokens: number | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  model: string | null;

  /** Estimated cost in USD computed at tracking time from model pricing. */
  @Column({ type: 'decimal', precision: 10, scale: 6, default: 0 })
  costUsd: number;

  @Column({ type: 'varchar', length: 255, nullable: true })
  sessionId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  documentId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
