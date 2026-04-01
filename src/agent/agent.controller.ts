import { Body, Controller, Post, Logger } from '@nestjs/common';
import { AgentService } from './agent.service';
import { ChatRequestDto } from './dto/chat-request.dto';
import { ChatResponseDto } from './dto/chat-response.dto';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';

@Controller('chat')
export class AgentController {
  private readonly logger = new Logger(AgentController.name);

  constructor(private readonly agentService: AgentService) {}

  @Post()
  async chat(
    @GetAuth() auth: AuthInfo,
    @Body() body: ChatRequestDto,
  ): Promise<ChatResponseDto> {
    this.logger.log(`Chat request from ${auth.userId}: "${body.question}"`);
    return this.agentService.chat(body.question, auth, body.sessionId, body.docId);
  }
}
