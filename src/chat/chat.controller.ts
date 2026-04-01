import { Controller, Get, Param } from '@nestjs/common';
import { ChatHistoryService } from './chat-history.service';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';

@Controller('sessions')
export class ChatController {
  constructor(private readonly historyService: ChatHistoryService) {}

  @Get()
  async list(@GetAuth() auth: AuthInfo) {
    return this.historyService.listSessions(auth.userId);
  }

  @Get(':sessionId/messages')
  async messages(@Param('sessionId') sessionId: string) {
    return this.historyService.getRecentMessages(sessionId, 100);
  }
}
