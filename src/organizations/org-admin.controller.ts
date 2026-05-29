import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { GetAuth } from '../auth/get-auth.decorator';
import { RequirePermission } from '../auth/require-permission.decorator';
import { Permission } from '../auth/permissions';
import type { AuthInfo } from '../auth/auth.types';
import { OrgAdminService } from './org-admin.service';
import { OrgRole } from './entities/org-member.entity';

@RequirePermission(Permission.MANAGE_ORG)
@Controller('org-admin')
export class OrgAdminController {
  constructor(private readonly orgAdminService: OrgAdminService) {}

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
    @Body() body: {
      name?: string;
      defaultIsPublic?: boolean;
      defaultAllowedRoles?: string[];
      defaultIngestionMethod?: 'auto' | 'vlm';
    },
  ) {
    return this.orgAdminService.updateSettings(auth.orgId!, body);
  }
}
