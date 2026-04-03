import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { DocumentService } from './document.service';

@Controller('folders')
export class FoldersController {
  constructor(private readonly documentService: DocumentService) {}

  @Post()
  async create(
    @GetAuth() auth: AuthInfo,
    @Body() body: { folderName: string; parentId?: string },
  ) {
    return this.documentService.createFolder(auth.userId, body.folderName, body.parentId);
  }

  @Get()
  async listRoot(@GetAuth() auth: AuthInfo) {
    return this.documentService.listFolder(auth.userId, undefined);
  }

  @Get(':folderId')
  async listByFolder(
    @GetAuth() auth: AuthInfo,
    @Param('folderId') folderId: string,
  ) {
    return this.documentService.listFolder(auth.userId, folderId);
  }

  @Patch(':folderId')
  async update(
    @GetAuth() auth: AuthInfo,
    @Param('folderId') folderId: string,
    @Body() body: { folderName?: string },
  ) {
    return this.documentService.updateFolder(folderId, auth.userId, body);
  }

  @Delete(':folderId')
  async delete(
    @GetAuth() auth: AuthInfo,
    @Param('folderId') folderId: string,
  ) {
    await this.documentService.deleteFolder(folderId, auth.userId);
    return { success: true };
  }
}

