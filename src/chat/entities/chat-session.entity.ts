import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('chat_sessions')
export class ChatSessionEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @Column({ type: 'varchar', length: 255, nullable: true })
  @Index()
  orgId: string | null;

  @Column({ default: 'New Conversation' })
  title: string;

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  @Column({ default: 0 })
  summarizedUpToCount: number;

  @Column('json', { nullable: true })
  currentDraft: object | null;

  @Column({ type: 'varchar', nullable: true })
  scopedDocId: string | null;

  @CreateDateColumn()
  createdAt: Date;
}