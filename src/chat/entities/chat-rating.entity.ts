import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Unique } from 'typeorm';

@Entity('chat_ratings')
@Unique('UQ_chat_rating_session_idx_user', ['sessionId', 'messageIdx', 'userId'])
export class ChatRatingEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  sessionId: string;

  @Column()
  messageIdx: number;

  @Column()
  userId: string;

  @Column()
  rating: boolean;

  @Column({ type: 'text', nullable: true })
  comment: string | null;

  @CreateDateColumn()
  createdAt: Date;
}
