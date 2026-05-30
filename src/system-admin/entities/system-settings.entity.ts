import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  UpdateDateColumn,
} from 'typeorm';

/**
 * Single-row table storing runtime-editable system settings.
 * NULL columns mean "use environment variable / hardcoded default".
 */
@Entity('system_settings')
export class SystemSettingsEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  // ─── Models ──────────────────────────────────────────────────────────────
  @Column({ type: 'varchar', length: 100, nullable: true })
  llmModel: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  embeddingModel: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  vlmModel: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  faithfulnessModel: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  cohereRerankModel: string | null;

  // ─── Feature toggles ────────────────────────────────────────────────────
  @Column({ type: 'boolean', nullable: true })
  vlmEnabled: boolean | null;

  @Column({ type: 'boolean', nullable: true })
  faithfulnessCheckEnabled: boolean | null;

  @Column({ type: 'boolean', nullable: true })
  cohereEnabled: boolean | null;

  @Column({ type: 'boolean', nullable: true })
  scanPreprocessingEnabled: boolean | null;

  // ─── Chunking ────────────────────────────────────────────────────────────
  @Column({ type: 'int', nullable: true })
  parentChunkSize: number | null;

  @Column({ type: 'int', nullable: true })
  parentChunkOverlap: number | null;

  @Column({ type: 'int', nullable: true })
  childChunkSize: number | null;

  @Column({ type: 'int', nullable: true })
  childChunkOverlap: number | null;

  // ─── Retrieval ───────────────────────────────────────────────────────────
  @Column({ type: 'int', nullable: true })
  topKRetrieval: number | null;

  @Column({ type: 'int', nullable: true })
  topNToLLM: number | null;

  @Column({ type: 'float', nullable: true })
  minChunkScore: number | null;

  @Column({ type: 'float', nullable: true })
  rerankerMinScore: number | null;

  // ─── Model pricing (JSON map) ───────────────────────────────────────────
  @Column({ type: 'json', nullable: true })
  modelPrices: Record<string, { input: number; output: number }> | null;

  @UpdateDateColumn()
  updatedAt: Date;
}
