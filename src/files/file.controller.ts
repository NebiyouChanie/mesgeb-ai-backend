import {
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { access } from 'fs/promises';
import { createReadStream } from 'fs';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { FileService } from './file.service';

@Controller('files')
export class FileController {
  constructor(private readonly fileService: FileService) {}

  @Get(':fileId/raw')
  async getRawFile(
    @GetAuth() auth: AuthInfo,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ) {
    const file = await this.fileService.getById(fileId);
    if (!file) throw new NotFoundException('File not found');

    // Scope to org: only allow access if file belongs to user's org
    if (file.orgId !== auth.orgId) {
      throw new ForbiddenException('Access denied');
    }

    const filePath = this.fileService.getStoragePath(file.id);

    await access(filePath).catch(() => {
      throw new NotFoundException('File not found on disk');
    });

    res.setHeader('Content-Type', file.fileMimeType);
    res.setHeader('Content-Length', String(file.fileSize));

    const stream = createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).end();
      }
      res.destroy();
    });
    stream.pipe(res);
  }
}
