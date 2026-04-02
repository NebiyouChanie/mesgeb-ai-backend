import { Body, Controller, Post, Logger, Sse, Param, MessageEvent, Header } from '@nestjs/common';
import { Observable } from 'rxjs';
import { AgentService } from './agent.service';
import { ChatRequestDto } from './dto/chat-request.dto';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';

@Controller('chat')
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(private readonly agentService: AgentService) {}

  // Step 1: Start the chat — saves the message, begins generation in background
  @Post()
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
}
