import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm';

@Entity('chat_messages')
export class ChatMessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column()
  sessionId: string;

  @Column()
  role: 'human' | 'ai';

  @Column('text')
  content: string;

  @Column('json', { nullable: true })
  sources: object[];   // sources from AI responses

  @Column({ nullable: true })
  langfuseTraceId: string;   // Langfuse trace ID for Phase 18 rating linkage

  @Column({ default: false })
  unverified: boolean;

  @Column({ default: false })
  error: boolean;

  @Column('json', { nullable: true })
  documentDraft: object | null;

  @Column('json', { nullable: true })
  fileIds: string[] | null;

  @CreateDateColumn()
  createdAt: Date;
}