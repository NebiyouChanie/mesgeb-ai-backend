import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('organizations')
export class OrganizationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ length: 255 })
  name: string;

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

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
