import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('document_meta')
export class DocumentMetaEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true })
  fileId: string;        // same as docId in Weaviate

  @Column()
  filename: string;

  @Column({ default: false })
  isPublic: boolean;     // if true, all roles can access without a document_access row

  @Column()
  uploadedBy: string;    // userId      ?????

  @CreateDateColumn()
  createdAt: Date;
}