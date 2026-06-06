import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { mkdirSync } from 'fs';
import { extname } from 'path';
import { v4 as uuidv4 } from 'uuid';
import { GetAuth } from '../auth/get-auth.decorator';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import type { AuthInfo } from '../auth/auth.types';
import { OrgAdminService } from './org-admin.service';
import { OrgRole } from './entities/org-member.entity';
import { FileService } from '../files/file.service';

@RequirePermission(Permission.MANAGE_ORG)
@Controller('org-admin')
export class OrgAdminController {
  constructor(
    private readonly orgAdminService: OrgAdminService,
    private readonly fileService: FileService,
  ) {}

  // ─── Members ────────────────────────────────────────────────────────────

  @Get('members')
  async listMembers(@GetAuth() auth: AuthInfo) {
    return this.orgAdminService.listMembers(auth.orgId!);
  }

  @Get('users')
  async listUsers(@GetAuth() auth: AuthInfo) {
    return this.orgAdminService.listMembersEnriched(auth.orgId!);
  }

  @Get('users/:memberId')
  async getUser(
    @GetAuth() auth: AuthInfo,
    @Param('memberId') memberId: string,
  ) {
    return this.orgAdminService.getMember(auth.orgId!, memberId);
  }

  @Post('members')
  async addMember(
    @GetAuth() auth: AuthInfo,
    @Body() body: { userId: string; role?: OrgRole },
  ) {
    return this.orgAdminService.addMember(
      auth.orgId!,
      body.userId,
      body.role ?? OrgRole.MEMBER,
    );
  }

  @Patch('members/:memberId/role')
  async updateRole(
    @GetAuth() auth: AuthInfo,
    @Param('memberId') memberId: string,
    @Body() body: { role: OrgRole },
  ) {
    return this.orgAdminService.updateMemberRole(
      auth.orgId!,
      memberId,
      body.role,
      auth.userId,
    );
  }

  @Delete('members/:memberId')
  async removeMember(
    @GetAuth() auth: AuthInfo,
    @Param('memberId') memberId: string,
  ) {
    await this.orgAdminService.removeMember(auth.orgId!, memberId, auth.userId);
    return { success: true };
  }

  // ─── Invitations ──────────────────────────────────────────────────────

  @Post('invite')
  async inviteMember(
    @GetAuth() auth: AuthInfo,
    @Body() body: { emailAddress: string; role?: OrgRole },
  ) {
    return this.orgAdminService.inviteMember(
      auth.orgId!,
      { emailAddress: body.emailAddress, role: body.role ?? OrgRole.MEMBER },
      auth.userId,
    );
  }

  @Get('invitations')
  async listInvitations(@GetAuth() auth: AuthInfo) {
    return this.orgAdminService.listInvitations(auth.orgId!);
  }

  @Delete('invitations/:invitationId')
  async revokeInvitation(
    @GetAuth() auth: AuthInfo,
    @Param('invitationId') invitationId: string,
  ) {
    await this.orgAdminService.revokeInvitation(auth.orgId!, invitationId, auth.userId);
    return { success: true };
  }

  // ─── Stats ──────────────────────────────────────────────────────────────

  @Get('stats')
  async getStats(@GetAuth() auth: AuthInfo) {
    return this.orgAdminService.getOrgStats(auth.orgId!);
  }

  @Get('usage')
  async getUsage(@GetAuth() auth: AuthInfo) {
    return this.orgAdminService.getOrgUsage(auth.orgId!);
  }

  // ─── Settings ──────────────────────────────────────────────────────────

  @Get('settings')
  async getSettings(@GetAuth() auth: AuthInfo) {
    return this.orgAdminService.getSettings(auth.orgId!);
  }

  @Patch('settings')
  async updateSettings(
    @GetAuth() auth: AuthInfo,
    @Body() body: Record<string, unknown>,
  ) {
    return this.orgAdminService.updateSettings(auth.orgId!, body);
  }

  // ─── Logo ──────────────────────────────────────────────────────────────

  @Post('settings/logo')
  @UseInterceptors(
    FileInterceptor('logo', {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          const dir = process.env.FILES_TEMP_DIR ?? '/tmp/knowledge-uploads';
          mkdirSync(dir, { recursive: true });
          cb(null, dir);
        },
        filename: (_req, _file, cb) => {
          cb(null, `${uuidv4()}${extname(_file.originalname)}`);
        },
      }),
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
      fileFilter: (_req, file, cb) => {
        if (!file.mimetype.startsWith('image/')) {
          cb(new BadRequestException('Only image files are allowed') as any, false);
        } else {
          cb(null, true);
        }
      },
    }),
  )
  async uploadLogo(
    @GetAuth() auth: AuthInfo,
    @UploadedFile() file: Express.Multer.File,
  ) {
    if (!file) throw new BadRequestException('No file provided');

    const stored = await this.fileService.store(
      file.path,
      file.originalname,
      file.mimetype,
      auth.userId,
      auth.orgId,
    );

    await this.orgAdminService.updateSettings(auth.orgId!, { logoFileId: stored.id });

    return { logoFileId: stored.id };
  }

  @Delete('settings/logo')
  async deleteLogo(@GetAuth() auth: AuthInfo) {
    const settings = await this.orgAdminService.getSettings(auth.orgId!);
    if (settings.logoFileId) {
      await this.fileService.deleteById(settings.logoFileId);
      await this.orgAdminService.updateSettings(auth.orgId!, { logoFileId: null });
    }
    return { success: true };
  }
}
