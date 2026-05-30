import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('tenant_usage')
export class TenantUsageEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255, unique: true })
  orgId: string;

  /** Monthly credit counter — reset on the 1st. */
  @Column({ type: 'int', default: 0 })
  usedCredits: number;

  /** Monthly total tokens counter — reset on the 1st. */
  @Column({ type: 'int', default: 0 })
  usedTokens: number;

  /** Monthly estimated cost in USD — reset on the 1st. */
  @Column({ type: 'decimal', precision: 10, scale: 6, default: 0 })
  usedCostUsd: number;

  /** Start of the current billing period. */
  @Column({ type: 'date' })
  periodStart: string;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
