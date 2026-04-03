import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// `DocumentEntity.id` is the user-facing "document ID".
// `DocumentEntity.weaviateDocId` is the UUID stored in every Weaviate chunk.
// They can be the same value (simplest approach) or different (if we ever want
// to re-ingest without changing the user-facing document ID).
// For simplicity in this MVP they are the same.

@Entity('documents')
export class DocumentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;                   // this is the "docId" referenced in Weaviate chunks

  @Column()
  userId: string;

  @Column({ type: 'varchar', nullable: true })
  folderId: string | null;      // which folder it lives in (null = root)

  @Column()
  fileId: string;               // FK to FileEntity

  @Column()
  docName: string;              // display name (defaults to originalFileName)

  // Access control (replaces DocumentMetaEntity from iteration 2)
  @Column({ default: false })
  isPublic: boolean;

  @Column({ type: 'json' })
  allowedRoles: string[] = [];

  // Ingestion tracking
  @Column({ type: 'varchar', nullable: true })
  weaviateDocId: string;        // the UUID stored in Weaviate chunk metadata

  @Column({
    type: 'enum',
    enum: ['pending', 'processing', 'ingested', 'failed'],
    default: 'pending',
  })
  ingestionStatus: string;

  @Column({ type: 'text', nullable: true })
  ingestionError: string | null;

  @Column({ type: 'int', nullable: true })
  chunkCount: number | null;

  @Column({ type: 'int', nullable: true })
  ingestionProgress: number | null;  // 0–100

  @Column({ type: 'text', nullable: true })
  ingestionMessage: string | null;   // "Embedding chunks 34/71"

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}