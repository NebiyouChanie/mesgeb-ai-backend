import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LangfuseService } from '../shared/langfuse/langfuse.service';
import { ChatHistoryService } from './chat-history.service';
import { ChatRatingEntity } from './entities/chat-rating.entity';

@Injectable()
export class ChatRatingService {
  constructor(
    @InjectRepository(ChatRatingEntity)
    private readonly ratings: Repository<ChatRatingEntity>,
    private readonly historyService: ChatHistoryService,
    private readonly langfuseService: LangfuseService,
  ) {}

  /**
   * Upserts the user's rating for the assistant message at chronological index `messageIdx`.
   * Forwards to Langfuse when the message has a stored trace id (streaming turns).
   */
  async upsertRating(
    userId: string,
    sessionId: string,
    messageIdx: number,
    rating: boolean,
    comment?: string,
    orgId: string | null = null,
  ): Promise<ChatRatingEntity> {
    await this.historyService.assertSessionOwned(sessionId, userId, orgId);

    const messages = await this.historyService.getMessagesChronological(sessionId);
    if (messageIdx < 0 || messageIdx >= messages.length) {
      throw new NotFoundException('Message not found at this index');
    }

    const target = messages[messageIdx];
    if (target.role !== 'ai') {
      throw new BadRequestException('Only assistant messages can be rated');
    }

    let row = await this.ratings.findOne({
      where: { sessionId, messageIdx, userId },
    });

    if (row) {
      row.rating = rating;
      row.comment = comment ?? null;
    } else {
      row = this.ratings.create({
        sessionId,
        messageIdx,
        userId,
        rating,
        comment: comment ?? null,
      });
    }

    await this.ratings.save(row);

    if (target.langfuseTraceId) {
      this.langfuseService.scoreTrace(target.langfuseTraceId, rating, comment);
      await this.langfuseService.flush();
    }

    return row;
  }

  async listRatingsForSession(userId: string, sessionId: string, orgId: string | null = null): Promise<ChatRatingEntity[]> {
    await this.historyService.assertSessionOwned(sessionId, userId, orgId);
    return this.ratings.find({
      where: { sessionId, userId },
      order: { messageIdx: 'ASC' },
    });
  }
}
