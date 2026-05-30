import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('membership_plans')
export class MembershipPlanEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100, unique: true })
  name: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  description: string | null;

  /** Maximum documents allowed. -1 = unlimited. */
  @Column({ type: 'int', default: 100 })
  maxDocuments: number;

  /** Maximum storage in bytes. 0 = unlimited. */
  @Column({ type: 'bigint', default: 0 })
  maxStorageBytes: number;

  /** Maximum members allowed. -1 = unlimited. */
  @Column({ type: 'int', default: -1 })
  maxMembers: number;

  /** Monthly credit limit. -1 = unlimited. */
  @Column({ type: 'int', default: -1 })
  monthlyCredits: number;

  /** Whether this plan is auto-assigned to new tenants. */
  @Column({ default: false })
  isDefault: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
