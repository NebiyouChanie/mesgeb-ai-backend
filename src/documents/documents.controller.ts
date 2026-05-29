import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  InternalServerErrorException,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { createReadStream, mkdirSync } from 'fs';
import { access } from 'fs/promises';
import { extname } from 'path';
import { v4 as uuidv4 } from 'uuid';
import type { Response } from 'express';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import { DocumentService } from './document.service';
import type { UpdateDocumentPatch } from './document.service';
import { FileService } from '../files/file.service';

@RequirePermission(Permission.VIEW)
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly fileService: FileService,
  ) {}

  @Get()
  async list(
    @GetAuth() auth: AuthInfo,
    @Query('folderId') folderId?: string,
    @Query('tags') tagsRaw?: string,
  ) {
    const tags = tagsRaw
      ? tagsRaw.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean)
      : undefined;
    return this.documentService.listFolder(auth.userId, auth.orgId, folderId, tags);
  }

  @Get('tags')
  async listTags(@GetAuth() auth: AuthInfo) {
    return this.documentService.listAllTags(auth.userId, auth.orgId);
  }

  @RequirePermission(Permission.UPLOAD)
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (req, file, cb) => {
          const dir = process.env.FILES_TEMP_DIR ?? '/tmp/knowledge-uploads';
          mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (req, file, cb) => {
          cb(null, `${uuidv4()}${extname(file.originalname)}`);
        },
      }),
      limits: {
        fileSize: (parseInt(process.env.FILES_MAX_SIZE_MB ?? '100', 10) || 100) * 1024 * 1024,
      },
    }),
  )
  async upload(
    @GetAuth() auth: AuthInfo,
    @UploadedFile() file: Express.Multer.File,
    @Body('folderId') folderId?: string,
    @Body('isPublic') isPublicRaw?: string,
    @Body('allowedRoles') allowedRolesRaw?: string,
    @Body('ingestionMethod') ingestionMethodRaw?: string,
  ) {
    if (!file) throw new BadRequestException('No file provided');
    const isPublic = isPublicRaw === 'true';
    const allowedRoles = allowedRolesRaw
      ? allowedRolesRaw.split(',').map((r) => r.trim()).filter(Boolean)
      : [auth.role];
    const ingestionMethod: 'auto' | 'vlm' =
      ingestionMethodRaw === 'vlm' ? 'vlm' : 'auto';

    // Multer/busboy reads multipart filenames as latin1, but browsers send them
    // as UTF-8. Re-decode to get the correct string for non-ASCII names (e.g. Amharic).
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');

    const doc = await this.documentService.upload(
      file.path,
      originalName,
      file.mimetype,
      auth,
      folderId ?? null,
      isPublic,
      allowedRoles,
      ingestionMethod,
    );

    return { documentId: doc.id, fileId: doc.fileId, status: doc.ingestionStatus };
  }

  @Get(':docId')
  async getOne(@GetAuth() auth: AuthInfo, @Param('docId') docId: string) {
    return this.documentService.getById(docId, auth.userId, auth.orgId);
  }

  @Get(':docId/download')
  async download(
    @GetAuth() auth: AuthInfo,
    @Param('docId') docId: string,
    @Res() res: Response,
  ) {
    const doc = await this.documentService.getByIdAccessible(docId, auth.userId, auth.role, auth.orgId);
    const file = await this.fileService.getById(doc.fileId);
    if (!file) throw new BadRequestException('File not found');
    const filePath = this.fileService.getStoragePath(file.id);

    await access(filePath).catch(() => {
      throw new NotFoundException('File not found on disk');
    });

    res.setHeader('Content-Type', file.fileMimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(file.originalFileName)}"`,
    );
    res.setHeader('Content-Length', String(file.fileSize));

    const stream = createReadStream(filePath);
    stream.on('error', (err) => {
      if (!res.headersSent) {
        throw new InternalServerErrorException('Failed to stream file');
      }
      res.destroy(err);
    });
    stream.pipe(res);
  }

  @RequirePermission(Permission.UPLOAD)
  @Patch(':docId')
  async update(
    @GetAuth() auth: AuthInfo,
    @Param('docId') docId: string,
    @Body() body: UpdateDocumentPatch,
  ) {
    return this.documentService.updateDocument(docId, auth.userId, auth.orgId, body);
  }

  @RequirePermission(Permission.UPLOAD)
  @Patch(':docId/move')
  async move(
    @GetAuth() auth: AuthInfo,
    @Param('docId') docId: string,
    @Body() body: { targetFolderId: string | null },
  ) {
    await this.documentService.moveDocument(
      docId,
      auth.userId,
      auth.orgId,
      body.targetFolderId ?? null,
    );
    return { success: true };
  }

  @RequirePermission(Permission.DELETE)
  @Delete(':docId')
  async delete(@GetAuth() auth: AuthInfo, @Param('docId') docId: string) {
    await this.documentService.deleteDocument(docId, auth.userId, auth.orgId);
    return { success: true };
  }

}
