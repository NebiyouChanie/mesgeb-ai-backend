import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch } from '@nestjs/common';
import { ChatHistoryService } from './chat-history.service';
import { ChatRatingService } from './chat-rating.service';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';

@Controller('sessions')
export class ChatController {
  constructor(
    private readonly historyService: ChatHistoryService,
    private readonly chatRatingService: ChatRatingService,
  ) {}

  @Get()
  async list(@GetAuth() auth: AuthInfo) {
    return this.historyService.listSessions(auth.userId);
  }

  @Get(':sessionId/messages')
  async messages(@Param('sessionId') sessionId: string) {
    return this.historyService.getRecentMessages(sessionId, 100);
  }

  /** Current user's saved ratings for this session (for UI persistence across refresh). */
  @Get(':sessionId/ratings')
  async ratings(@Param('sessionId') sessionId: string, @GetAuth() auth: AuthInfo) {
    const rows = await this.chatRatingService.listRatingsForSession(auth.userId, sessionId);
    return {
      ratings: rows.map((r) => ({
        messageIdx: r.messageIdx,
        rating: r.rating,
        comment: r.comment,
      })),
    };
  }

  @Patch(':sessionId/title')
  async rename(
    @Param('sessionId') sessionId: string,
    @Body('title') title: string,
    @GetAuth() auth: AuthInfo,
  ) {
    const session = await this.historyService.listSessions(auth.userId)
      .then((sessions) => sessions.find((s) => s.id === sessionId));
    if (!session) throw new NotFoundException('Session not found');
    await this.historyService.setSessionTitle(sessionId, title);
    return { id: sessionId, title };
  }

  @Delete(':sessionId')
  @HttpCode(204)
  async delete(@Param('sessionId') sessionId: string, @GetAuth() auth: AuthInfo) {
    const deleted = await this.historyService.deleteSession(sessionId, auth.userId);
    if (!deleted) throw new NotFoundException('Session not found');
  }
}
