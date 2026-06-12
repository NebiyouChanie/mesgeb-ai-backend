import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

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

  @Column({ type: 'varchar', length: 255, nullable: true })
  @Index()
  orgId: string | null;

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
    enum: ['pending', 'processing', 'ingested', 'failed', 'pending_review'],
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

  // ── Rich metadata ──────────────────────────────────────────────────────────

  @Column({ type: 'json', nullable: true })
  tags: string[] = [];               // ["finance", "Q2-2024", "audit"]

  @Column({ type: 'text', nullable: true })
  description: string | null;       // User-provided or AI-generated summary

  @Column({ type: 'date', nullable: true })
  documentDate: Date | null;         // The date the document is *about*

  @Column({ type: 'varchar', nullable: true })
  documentType: string | null;       // "letter", "contract", "report", etc.

  @Column({ type: 'varchar', nullable: true })
  detectedLanguage: string | null;   // "am", "en", "am+en" (from VLM pipeline)

  @Column({ type: 'varchar', default: 'auto' })
  ingestionMethod: 'auto' | 'vlm';   // 'auto' = smart detect; 'vlm' = always OCR all pages

  @Column({ type: 'varchar', default: 'narrative' })
  chunkingStrategy: string;           // 'narrative' | 'record_regex:<pattern>' | 'record_llm'

  @Column({ type: 'int', nullable: true })
  recordCount: number | null;         // number of records detected by structure detector

  @Column({ type: 'int', nullable: true })
  embeddingTokensUsed: number | null; // total tokens consumed during embedding

  @Column({ type: 'json', nullable: true })
  suggestedTags: string[] | null;    // LLM-suggested tags — user confirms or edits

  @Column('json', { nullable: true })
  extractedTemplate: object | null;  // ExtractedTemplate JSON for documentType='template'

  @Column({ type: 'varchar', default: 'upload' })
  source: 'upload' | 'chat-attachment';

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}