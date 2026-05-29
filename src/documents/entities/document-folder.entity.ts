import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// Folders form a tree via `parentId`. There is no enforced depth limit in the DB
// but a reasonable UI limit of 5 levels is enough.

@Entity('document_folders')
export class DocumentFolderEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  @Index()
  orgId: string | null;

  @Column({ type: 'varchar', nullable: true })
  parentId: string | null;      // null = root folder

  @Column()
  folderName: string;           // "HR Policies", "Machine Manuals", etc.

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}