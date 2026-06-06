import {
  Body,
  Controller,
  Post,
  Patch,
  Logger,
  Sse,
  Param,
  Res,
  MessageEvent,
  Header,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Observable } from 'rxjs';
import { AgentService } from './agent.service';
import { DocumentExportService } from './document-export.service';
import { ChatRequestDto } from './dto/chat-request.dto';
import { ExportDocumentDto } from './dto/export-document.dto';
import { ChatRatingService } from '../chat/chat-rating.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import { TemplatesService } from '../templates/templates.service';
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
    private readonly documentExportService: DocumentExportService,
    private readonly chatHistoryService: ChatHistoryService,
    private readonly templatesService: TemplatesService,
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

  @Post(':sessionId/export')
  async exportDocument(
    @Param('sessionId') sessionId: string,
    @Body() body: ExportDocumentDto,
    @GetAuth() auth: AuthInfo,
    @Res() res: Response,
  ): Promise<void> {
    await this.chatHistoryService.assertSessionOwned(sessionId, auth.userId, auth.orgId);

    let buffer: Buffer;

    if (body.templateId) {
      // Template-based export: load the template, parse the filled content as
      // structure elements, and generate with full formatting
      const template = await this.templatesService.getTemplate(body.templateId);
      if (!template) {
        res.status(404).json({ message: 'Template not found' });
        return;
      }
      buffer = await this.documentExportService.generateFromTemplate({
        template,
        filledBlocks: template.structure, // structure with variables already filled by the LLM
        title: body.title,
      });
    } else {
      // Markdown-based export (default path)
      buffer = await this.documentExportService.generateDocx({
        title: body.title,
        content: body.content,
        metadata: body.metadata,
      });
    }

    // Clear the draft from the session after successful export
    await this.chatHistoryService.updateSessionDraft(sessionId, null);

    const safeFilename = body.title.replace(/[^a-zA-Z0-9\u1200-\u137F\s._-]/g, '').trim() || 'document';

    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(safeFilename)}.docx"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }
}
