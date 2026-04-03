import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('files')
export class FileEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  uploadedBy: string;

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

