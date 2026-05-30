import {
  Body,
  Controller,
  Post,
  Patch,
  Logger,
  Sse,
  Param,
  MessageEvent,
  Header,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { AgentService } from './agent.service';
import { ChatRequestDto } from './dto/chat-request.dto';
import { ChatRatingService } from '../chat/chat-rating.service';
import { RateMessageDto } from '../chat/dto/rate-message.dto';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import { UsageLimitGuard } from '../auth/usage-limit.guard';

@RequirePermission(Permission.VIEW)
@Controller('chat')
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(
    private readonly agentService: AgentService,
    private readonly chatRatingService: ChatRatingService,
  ) {}

  // Step 1: Start the chat — saves the message, begins generation in background
  @Post()
  @UseGuards(UsageLimitGuard)
  async chat(
    @Body() body: ChatRequestDto,
    @GetAuth() auth: AuthInfo,
  ): Promise<{ sessionId: string }> {
    const sessionId = await this.agentService.startChat(body.question, auth, body.sessionId, body.docId);
    return { sessionId };
  }


  // Step 2: Subscribe to the stream
  @Sse(':sessionId/stream')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Accel-Buffering', 'no')
  streamChat(
    @Param('sessionId') sessionId: string,
    @GetAuth() auth: AuthInfo,
  ): Observable<MessageEvent> {
    return this.agentService.getStream(sessionId, auth.userId);
  }

  @Patch(':sessionId/messages/:messageIdx/rating')
  async rateMessage(
    @Param('sessionId') sessionId: string,
    @Param('messageIdx', ParseIntPipe) messageIdx: number,
    @Body() body: RateMessageDto,
    @GetAuth() auth: AuthInfo,
  ) {
    const row = await this.chatRatingService.upsertRating(
      auth.userId,
      sessionId,
      messageIdx,
      body.rating,
      body.comment,
      auth.orgId,
    );
    return {
      id: row.id,
      sessionId: row.sessionId,
      messageIdx: row.messageIdx,
      rating: row.rating,
      comment: row.comment,
      createdAt: row.createdAt,
    };
  }
}
