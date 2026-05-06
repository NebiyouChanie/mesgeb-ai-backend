import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('chat_sessions')
export class ChatSessionEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @Column({ default: 'New Conversation' })
  title: string;

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  @Column({ default: 0 })
  summarizedUpToCount: number;

  @CreateDateColumn()
  createdAt: Date;
}