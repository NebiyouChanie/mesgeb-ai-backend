import {
  BadRequestException,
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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { tmpdir } from 'os';
import { v4 as uuidv4 } from 'uuid';
import { Observable } from 'rxjs';
import { AgentService } from './agent.service';
import { DocumentExportService } from './document-export.service';
import { ChatRequestDto } from './dto/chat-request.dto';
import { ExportDocumentDto } from './dto/export-document.dto';
import { ChatRatingService } from '../chat/chat-rating.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import { TemplatesService } from '../templates/templates.service';
import { OrgAdminService } from '../organizations/org-admin.service';
import { FileService } from '../files/file.service';
import { RateMessageDto } from '../chat/dto/rate-message.dto';
import type { OrganizationProfile } from '../organizations/org-profile.types';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import { UsageLimitGuard } from '../auth/usage-limit.guard';
import { ChatThrottleGuard } from '../auth/chat-throttle.guard';

const ALLOWED_MIME_TYPES = [
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'application/pdf',
];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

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
    private readonly orgAdminService: OrgAdminService,
    private readonly fileService: FileService,
  ) {}

  // Upload a file for use in a chat message (image or PDF)
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: tmpdir(),
        filename: (_req, _file, cb) => cb(null, `chat-upload-${uuidv4()}`),
      }),
      limits: { fileSize: MAX_FILE_SIZE },
      fileFilter: (_req, file, cb) => {
        if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
          cb(null, true);
        } else {
          cb(new BadRequestException(`Unsupported file type: ${file.mimetype}`), false);
        }
      },
    }),
  )
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @GetAuth() auth: AuthInfo,
  ) {
    if (!file) throw new BadRequestException('No file provided');
    // Multer/busboy reads multipart filenames as latin1, but browsers send them
    // as UTF-8. Re-decode to get the correct string for non-ASCII names (e.g. Amharic).
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const entity = await this.fileService.store(
      file.path,
      originalName,
      file.mimetype,
      auth.userId,
      auth.orgId,
    );
    return { fileId: entity.id, fileName: entity.originalFileName, mimeType: entity.fileMimeType };
  }

  // Step 1: Start the chat — saves the message, begins generation in background
  @Post()
  @UseGuards(ChatThrottleGuard, UsageLimitGuard)
  async chat(
    @Body() body: ChatRequestDto,
    @GetAuth() auth: AuthInfo,
  ): Promise<{ sessionId: string }> {
    const sessionId = await this.agentService.startChat(body.question, auth, body.sessionId, body.docId, body.fileIds);
    return { sessionId };
  }


  // Step 2: Subscribe to the stream
  @Sse(':sessionId/stream')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Accel-Buffering', 'no')
  async streamChat(
    @Param('sessionId') sessionId: string,
    @GetAuth() auth: AuthInfo,
  ): Promise<Observable<MessageEvent>> {
    await this.chatHistoryService.assertSessionOwned(sessionId, auth.userId, auth.orgId);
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

    // Parse the blocks from the request body — the draft_document tool
    // always produces structured IR blocks, never Markdown.
    let blocks: import('../templates/types/template.types').StructureElement[];
    let style: import('../templates/types/template.types').TemplateStyle | undefined;
    let letterheadPosition: import('../templates/types/template.types').LetterheadPosition | null = null;

    try {
      const parsed = JSON.parse(body.content);
      blocks = Array.isArray(parsed) ? parsed : [{ type: 'paragraph', content: body.content, isVariable: false, formatting: {} }];
    } catch {
      // Fallback: if content is not JSON, wrap as paragraph blocks
      blocks = body.content
        .split('\n\n')
        .filter((p: string) => p.trim())
        .map((p: string) => ({ type: 'paragraph' as const, content: p.trim(), isVariable: false, formatting: {} }));
    }

    if (body.templateId) {
      const template = await this.templatesService.getTemplate(body.templateId);
      if (template) {
        style = template.style;
        letterheadPosition = template.letterheadPosition;
      }
    }

    // Load organization profile for branded header (if configured)
    let profile: OrganizationProfile | undefined;
    if (auth.orgId) {
      try {
        const settings = await this.orgAdminService.getSettings(auth.orgId);
        if (settings.nameAmharic || settings.nameEnglish || settings.logoFileId) {
          let logoImage: Buffer | undefined;
          if (settings.logoFileId) {
            try {
              const logoPath = this.fileService.getStoragePath(settings.logoFileId);
              const fs = await import('fs');
              logoImage = fs.readFileSync(logoPath);
            } catch { /* logo file missing — skip */ }
          }
          profile = {
            logoImage,
            logoMaxWidth: settings.logoMaxWidth ?? undefined,
            showOrgName: settings.showOrgName,
            showContacts: settings.showContacts,
            nameAmharic: settings.nameAmharic ?? undefined,
            nameEnglish: settings.nameEnglish ?? undefined,
            address: settings.profileAddress ?? undefined,
            phone: settings.profilePhone ?? undefined,
            fax: settings.profileFax ?? undefined,
            poBox: settings.profilePoBox ?? undefined,
            email: settings.profileEmail ?? undefined,
            website: settings.profileWebsite ?? undefined,
            swiftCode: settings.profileSwiftCode ?? undefined,
            extraFields: settings.profileExtraFields ?? undefined,
            brandColor: settings.profileBrandColor ?? undefined,
            headerLayout: settings.headerLayout as OrganizationProfile['headerLayout'],
            calendarPreference: settings.calendarPreference,
          };
        }
      } catch { /* no org settings — proceed without profile */ }
    }

    const buffer = await this.documentExportService.render({
      title: body.title,
      structure: blocks,
      style,
      letterheadPosition,
      profile,
    });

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
