import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('chat_messages')
export class ChatMessageEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  sessionId: string;

  @Column()
  role: 'human' | 'ai';

  @Column('text')
  content: string;

  @Column('json', { nullable: true })
  sources: object[];   // sources from AI responses

  @CreateDateColumn()
  createdAt: Date;
}