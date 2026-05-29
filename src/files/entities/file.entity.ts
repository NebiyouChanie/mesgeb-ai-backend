import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('files')
export class FileEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  uploadedBy: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  @Index()
  orgId: string | null;

  @Column()
  originalFileName: string;

  @Column()
  fileMimeType: string;

  @Column({ type: 'bigint' })
  fileSize: number;

  @Column()
  fileHash: string;

  @CreateDateColumn()
  createdAt: Date;
}

