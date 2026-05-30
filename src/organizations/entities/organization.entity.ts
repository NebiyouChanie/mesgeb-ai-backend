import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { MembershipPlanEntity } from '../../system-admin/entities/membership-plan.entity';

@Entity('organizations')
export class OrganizationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ length: 255 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  /** Clerk organization ID — matches the `org_id` claim in JWTs. */
  @Column({ type: 'varchar', length: 255, unique: true })
  clerkOrgId: string;

  @Column({ type: 'bigint', default: 0 })
  storageUsedBytes: number;

  /** Maximum storage in bytes. 0 = unlimited. */
  @Column({ type: 'bigint', default: 0 })
  maxStorageBytes: number;

  @Column({ default: true })
  isActive: boolean;

  @Column({ type: 'varchar', length: 36, nullable: true })
  membershipPlanId: string | null;

  @ManyToOne(() => MembershipPlanEntity, { nullable: true, eager: false })
  @JoinColumn({ name: 'membershipPlanId' })
  membershipPlan: MembershipPlanEntity | null;

  // ─── Org-level defaults ───────────────────────────────────────────────

  /** Default visibility for newly uploaded documents. */
  @Column({ default: false })
  defaultIsPublic: boolean;

  /** Default allowed roles for new uploads (JSON array). */
  @Column({ type: 'json', nullable: true })
  defaultAllowedRoles: string[] | null;

  /** Default ingestion method: 'auto' or 'vlm'. */
  @Column({ type: 'varchar', length: 10, default: 'auto' })
  defaultIngestionMethod: 'auto' | 'vlm';

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
