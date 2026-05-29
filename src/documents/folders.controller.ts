import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { GetAuth } from '../auth/get-auth.decorator';
import type { AuthInfo } from '../auth/auth.types';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import { DocumentService } from './document.service';

@RequirePermission(Permission.VIEW)
@Controller('folders')
export class FoldersController {
  constructor(private readonly documentService: DocumentService) {}

  @RequirePermission(Permission.UPLOAD)
  @Post()
  async create(
    @GetAuth() auth: AuthInfo,
    @Body() body: { folderName: string; parentId?: string },
  ) {
    return this.documentService.createFolder(auth.userId, auth.orgId, body.folderName, body.parentId);
  }

  @Get()
  async listRoot(@GetAuth() auth: AuthInfo) {
    return this.documentService.listFolder(auth.userId, auth.orgId, undefined);
  }

  @Get(':folderId')
  async listByFolder(
    @GetAuth() auth: AuthInfo,
    @Param('folderId') folderId: string,
  ) {
    return this.documentService.listFolder(auth.userId, auth.orgId, folderId);
  }

  @RequirePermission(Permission.UPLOAD)
  @Patch(':folderId')
  async update(
    @GetAuth() auth: AuthInfo,
    @Param('folderId') folderId: string,
    @Body() body: { folderName?: string },
  ) {
    return this.documentService.updateFolder(folderId, auth.userId, auth.orgId, body);
  }

  @RequirePermission(Permission.DELETE)
  @Delete(':folderId')
  async delete(
    @GetAuth() auth: AuthInfo,
    @Param('folderId') folderId: string,
  ) {
    await this.documentService.deleteFolder(folderId, auth.userId, auth.orgId);
    return { success: true };
  }
}

