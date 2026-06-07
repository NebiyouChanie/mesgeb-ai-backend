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

  // ─── Organization letterhead profile ──────────────────────────────────

  @Column({ type: 'varchar', nullable: true })
  logoFileId: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  nameAmharic: string | null;

  @Column({ type: 'varchar', length: 255, nullable: true })
  nameEnglish: string | null;

  @Column({ type: 'text', nullable: true })
  profileAddress: string | null;

  @Column({ type: 'varchar', nullable: true })
  profilePhone: string | null;

  @Column({ type: 'varchar', nullable: true })
  profileFax: string | null;

  @Column({ type: 'varchar', nullable: true })
  profilePoBox: string | null;

  @Column({ type: 'varchar', nullable: true })
  profileEmail: string | null;

  @Column({ type: 'varchar', nullable: true })
  profileWebsite: string | null;

  @Column({ type: 'varchar', nullable: true })
  profileSwiftCode: string | null;

  @Column({ type: 'json', nullable: true })
  profileExtraFields: { label: string; value: string }[] | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  profileBrandColor: string | null;

  @Column({ type: 'varchar', length: 40, default: 'logo-left-contacts-right' })
  headerLayout: 'logo-center-contacts-sides' | 'logo-left-contacts-right' | 'logo-left-only';

  /** Max logo width in pixels. null = use default (140px in export, 100px in preview). */
  @Column({ type: 'int', nullable: true })
  logoMaxWidth: number | null;

  /** Whether to show the org name (Amharic + English) in the header. */
  @Column({ default: true })
  showOrgName: boolean;

  /** Whether to show contact details in the header. */
  @Column({ default: true })
  showContacts: boolean;

  /** Calendar preference for date display: 'gc', 'ec', or 'both'. */
  @Column({ type: 'varchar', length: 10, default: 'ec' })
  calendarPreference: 'gc' | 'ec' | 'both';

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
