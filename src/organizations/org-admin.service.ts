import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createClerkClient } from '@clerk/backend';
import { OrgMemberEntity, OrgRole } from './entities/org-member.entity';
import { OrganizationEntity } from './entities/organization.entity';
import { DocumentEntity } from '../documents/entities/document.entity';
import { FileEntity } from '../files/entities/file.entity';

// ─── DTOs ───────────────────────────────────────────────────────────────────

export interface MemberDto {
  id: string;
  userId: string;
  role: OrgRole;
  joinedAt: Date;
}

export interface EnrichedMemberDto extends MemberDto {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  imageUrl: string | null;
  lastSignInAt: Date | null;
  documentCount: number;
  storageBytes: number;
}

export interface MemberDetailDto extends EnrichedMemberDto {
  createdAt: Date | null;
  lastActiveAt: Date | null;
  recentDocuments: { id: string; docName: string; createdAt: Date }[];
}

export interface InviteMemberDto {
  emailAddress: string;
  role: OrgRole;
}

export interface InvitationDto {
  id: string;
  emailAddress: string;
  role: string;
  status: string;
  createdAt: Date;
}

export interface OrgStatsDto {
  memberCount: number;
  documentCount: number;
  storageUsedBytes: number;
  maxStorageBytes: number;
}

export interface UsageByUserDto {
  userId: string;
  documentCount: number;
  storageBytes: number;
}

export interface DocsByStatusDto {
  status: string;
  count: number;
}

export interface OrgSettingsDto {
  name: string;
  defaultIsPublic: boolean;
  defaultAllowedRoles: string[];
  defaultIngestionMethod: 'auto' | 'vlm';
  // Letterhead profile
  logoFileId: string | null;
  nameAmharic: string | null;
  nameEnglish: string | null;
  profileAddress: string | null;
  profilePhone: string | null;
  profileFax: string | null;
  profilePoBox: string | null;
  profileEmail: string | null;
  profileWebsite: string | null;
  profileSwiftCode: string | null;
  profileExtraFields: { label: string; value: string }[] | null;
  profileBrandColor: string | null;
  headerLayout: string;
  // Logo display options
  logoMaxWidth: number | null;
  showOrgName: boolean;
  showContacts: boolean;
  calendarPreference: string;
}

export interface UpdateOrgSettingsDto {
  name?: string;
  defaultIsPublic?: boolean;
  defaultAllowedRoles?: string[];
  defaultIngestionMethod?: 'auto' | 'vlm';
  // Letterhead profile
  logoFileId?: string | null;
  nameAmharic?: string | null;
  nameEnglish?: string | null;
  profileAddress?: string | null;
  profilePhone?: string | null;
  profileFax?: string | null;
  profilePoBox?: string | null;
  profileEmail?: string | null;
  profileWebsite?: string | null;
  profileSwiftCode?: string | null;
  profileExtraFields?: { label: string; value: string }[] | null;
  profileBrandColor?: string | null;
  headerLayout?: 'logo-center-contacts-sides' | 'logo-left-contacts-right' | 'logo-left-only';
  // Logo display options
  logoMaxWidth?: number | null;
  showOrgName?: boolean;
  showContacts?: boolean;
  calendarPreference?: 'gc' | 'ec' | 'both';
}

export interface OrgUsageDto {
  storageUsedBytes: number;
  maxStorageBytes: number;
  documentCount: number;
  totalChunks: number;
  totalEmbeddingTokens: number;
  byUser: UsageByUserDto[];
  byStatus: DocsByStatusDto[];
}

// ─── Service ────────────────────────────────────────────────────────────────

@Injectable()
export class OrgAdminService {
  private readonly logger = new Logger(OrgAdminService.name);

  constructor(
    @InjectRepository(OrgMemberEntity)
    private readonly memberRepo: Repository<OrgMemberEntity>,
    @InjectRepository(OrganizationEntity)
    private readonly orgRepo: Repository<OrganizationEntity>,
    @InjectRepository(DocumentEntity)
    private readonly docRepo: Repository<DocumentEntity>,
    @InjectRepository(FileEntity)
    private readonly fileRepo: Repository<FileEntity>,
  ) {}

  /**
   * Find the organization row by Clerk orgId, creating it on first access
   * if it doesn't exist yet (Clerk is the source of truth for org creation).
   */
  private async findOrCreateOrg(clerkOrgId: string): Promise<OrganizationEntity> {
    let org = await this.orgRepo.findOne({ where: { clerkOrgId } });
    if (!org) {
      let name = clerkOrgId;
      try {
        const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });
        const clerkOrg = await clerk.organizations.getOrganization({ organizationId: clerkOrgId });
        name = clerkOrg.name;
      } catch (e) {
        this.logger.warn(`Could not fetch org name from Clerk for ${clerkOrgId}: ${e}`);
      }
      org = this.orgRepo.create({ clerkOrgId, name });
      org = await this.orgRepo.save(org);
      this.logger.log(`Auto-created organization row for ${clerkOrgId} (name: ${name})`);
    }
    return org;
  }

  // ─── Members ────────────────────────────────────────────────────────────

  async listMembers(orgId: string): Promise<MemberDto[]> {
    const members = await this.memberRepo.find({
      where: { orgId },
      order: { joinedAt: 'ASC' },
    });
    return members.map((m) => ({
      id: m.id,
      userId: m.userId,
      role: m.role,
      joinedAt: m.joinedAt,
    }));
  }

  async addMember(orgId: string, userId: string, role: OrgRole): Promise<MemberDto> {
    const existing = await this.memberRepo.findOne({ where: { orgId, userId } });
    if (existing) {
      throw new BadRequestException('User is already a member of this organization');
    }

    const member = this.memberRepo.create({ orgId, userId, role });
    const saved = await this.memberRepo.save(member);
    this.logger.log(`Added member ${userId} to org ${orgId} as ${role}`);

    return { id: saved.id, userId: saved.userId, role: saved.role, joinedAt: saved.joinedAt };
  }

  async updateMemberRole(
    orgId: string,
    memberId: string,
    newRole: OrgRole,
    requestingUserId: string,
  ): Promise<MemberDto> {
    const member = await this.memberRepo.findOne({ where: { id: memberId, orgId } });
    if (!member) {
      throw new NotFoundException('Member not found in this organization');
    }

    // Prevent admin from demoting themselves (would lock out the org)
    if (member.userId === requestingUserId && newRole !== OrgRole.ADMIN) {
      const adminCount = await this.memberRepo.count({
        where: { orgId, role: OrgRole.ADMIN },
      });
      if (adminCount <= 1) {
        throw new BadRequestException(
          'Cannot demote yourself — you are the only admin. Promote another member first.',
        );
      }
    }

    member.role = newRole;
    const saved = await this.memberRepo.save(member);
    this.logger.log(`Updated member ${member.userId} role to ${newRole} in org ${orgId}`);

    return { id: saved.id, userId: saved.userId, role: saved.role, joinedAt: saved.joinedAt };
  }

  async removeMember(
    orgId: string,
    memberId: string,
    requestingUserId: string,
  ): Promise<void> {
    const member = await this.memberRepo.findOne({ where: { id: memberId, orgId } });
    if (!member) {
      throw new NotFoundException('Member not found in this organization');
    }

    // Prevent removing yourself if you're the last admin
    if (member.userId === requestingUserId) {
      const adminCount = await this.memberRepo.count({
        where: { orgId, role: OrgRole.ADMIN },
      });
      if (adminCount <= 1 && member.role === OrgRole.ADMIN) {
        throw new BadRequestException(
          'Cannot remove yourself — you are the only admin.',
        );
      }
    }

    // Remove from Clerk org first (source of truth)
    try {
      const clerk = this.getClerk();
      await clerk.organizations.deleteOrganizationMembership({
        organizationId: orgId,
        userId: member.userId,
      });
    } catch (e: any) {
      // If already removed from Clerk, that's fine
      if (e?.status !== 404) {
        throw e;
      }
    }

    await this.memberRepo.remove(member);
    this.logger.log(`Removed member ${member.userId} from org ${orgId}`);
  }

  // ─── Stats ──────────────────────────────────────────────────────────────

  async getOrgStats(orgId: string): Promise<OrgStatsDto> {
    const [memberCount, documentCount, org] = await Promise.all([
      this.memberRepo.count({ where: { orgId } }),
      this.docRepo.count({ where: { orgId } }),
      this.findOrCreateOrg(orgId),
    ]);

    return {
      memberCount,
      documentCount,
      storageUsedBytes: Number(org?.storageUsedBytes ?? 0),
      maxStorageBytes: Number(org?.maxStorageBytes ?? 0),
    };
  }

  // ─── Usage ──────────────────────────────────────────────────────────────

  async getOrgUsage(orgId: string): Promise<OrgUsageDto> {
    const org = await this.findOrCreateOrg(orgId);

    // Aggregate totals
    const totals = await this.docRepo
      .createQueryBuilder('d')
      .select('COUNT(*)', 'docCount')
      .addSelect('COALESCE(SUM(d.chunkCount), 0)', 'totalChunks')
      .addSelect('COALESCE(SUM(d.embeddingTokensUsed), 0)', 'totalTokens')
      .where('d.orgId = :orgId', { orgId })
      .getRawOne();

    // Storage by user (join files to get fileSize)
    const byUserRaw: { userId: string; docCount: string; storageBytes: string }[] =
      await this.docRepo
        .createQueryBuilder('d')
        .innerJoin(FileEntity, 'f', 'f.id = d.fileId')
        .select('d.userId', 'userId')
        .addSelect('COUNT(*)', 'docCount')
        .addSelect('COALESCE(SUM(f.fileSize), 0)', 'storageBytes')
        .where('d.orgId = :orgId', { orgId })
        .groupBy('d.userId')
        .orderBy('storageBytes', 'DESC')
        .getRawMany();

    // Documents by ingestion status
    const byStatusRaw: { status: string; count: string }[] = await this.docRepo
      .createQueryBuilder('d')
      .select('d.ingestionStatus', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('d.orgId = :orgId', { orgId })
      .groupBy('d.ingestionStatus')
      .getRawMany();

    return {
      storageUsedBytes: Number(org?.storageUsedBytes ?? 0),
      maxStorageBytes: Number(org?.maxStorageBytes ?? 0),
      documentCount: parseInt(totals.docCount, 10) || 0,
      totalChunks: parseInt(totals.totalChunks, 10) || 0,
      totalEmbeddingTokens: parseInt(totals.totalTokens, 10) || 0,
      byUser: byUserRaw.map((r) => ({
        userId: r.userId,
        documentCount: parseInt(r.docCount, 10) || 0,
        storageBytes: parseInt(r.storageBytes, 10) || 0,
      })),
      byStatus: byStatusRaw.map((r) => ({
        status: r.status,
        count: parseInt(r.count, 10) || 0,
      })),
    };
  }

  // ─── Settings ─────────────────────────────────────────────────────────

  async getSettings(orgId: string): Promise<OrgSettingsDto> {
    const org = await this.findOrCreateOrg(orgId);
    return {
      name: org.name,
      defaultIsPublic: org.defaultIsPublic,
      defaultAllowedRoles: org.defaultAllowedRoles ?? [],
      defaultIngestionMethod: org.defaultIngestionMethod,
      logoFileId: org.logoFileId,
      nameAmharic: org.nameAmharic,
      nameEnglish: org.nameEnglish,
      profileAddress: org.profileAddress,
      profilePhone: org.profilePhone,
      profileFax: org.profileFax,
      profilePoBox: org.profilePoBox,
      profileEmail: org.profileEmail,
      profileWebsite: org.profileWebsite,
      profileSwiftCode: org.profileSwiftCode,
      profileExtraFields: org.profileExtraFields,
      profileBrandColor: org.profileBrandColor,
      headerLayout: org.headerLayout,
      logoMaxWidth: org.logoMaxWidth,
      showOrgName: org.showOrgName,
      showContacts: org.showContacts,
      calendarPreference: org.calendarPreference,
    };
  }

  async updateSettings(orgId: string, patch: UpdateOrgSettingsDto): Promise<OrgSettingsDto> {
    const org = await this.findOrCreateOrg(orgId);

    if (patch.name !== undefined) org.name = patch.name;
    if (patch.defaultIsPublic !== undefined) org.defaultIsPublic = patch.defaultIsPublic;
    if (patch.defaultAllowedRoles !== undefined) org.defaultAllowedRoles = patch.defaultAllowedRoles;
    if (patch.defaultIngestionMethod !== undefined) org.defaultIngestionMethod = patch.defaultIngestionMethod;
    // Profile fields
    if (patch.logoFileId !== undefined) org.logoFileId = patch.logoFileId;
    if (patch.nameAmharic !== undefined) org.nameAmharic = patch.nameAmharic;
    if (patch.nameEnglish !== undefined) org.nameEnglish = patch.nameEnglish;
    if (patch.profileAddress !== undefined) org.profileAddress = patch.profileAddress;
    if (patch.profilePhone !== undefined) org.profilePhone = patch.profilePhone;
    if (patch.profileFax !== undefined) org.profileFax = patch.profileFax;
    if (patch.profilePoBox !== undefined) org.profilePoBox = patch.profilePoBox;
    if (patch.profileEmail !== undefined) org.profileEmail = patch.profileEmail;
    if (patch.profileWebsite !== undefined) org.profileWebsite = patch.profileWebsite;
    if (patch.profileSwiftCode !== undefined) org.profileSwiftCode = patch.profileSwiftCode;
    if (patch.profileExtraFields !== undefined) org.profileExtraFields = patch.profileExtraFields;
    if (patch.profileBrandColor !== undefined) org.profileBrandColor = patch.profileBrandColor;
    if (patch.headerLayout !== undefined) org.headerLayout = patch.headerLayout;
    if (patch.logoMaxWidth !== undefined) org.logoMaxWidth = patch.logoMaxWidth;
    if (patch.showOrgName !== undefined) org.showOrgName = patch.showOrgName;
    if (patch.showContacts !== undefined) org.showContacts = patch.showContacts;
    if (patch.calendarPreference !== undefined) org.calendarPreference = patch.calendarPreference;

    const saved = await this.orgRepo.save(org);
    this.logger.log(`Updated settings for org ${orgId}`);

    return this.getSettings(orgId);
  }

  // ─── Clerk helper ──────────────────────────────────────────────────────

  private getClerk() {
    return createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });
  }

  private async resolveClerkUser(userId: string): Promise<{
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    imageUrl: string | null;
    lastSignInAt: Date | null;
    createdAt: Date | null;
    lastActiveAt: Date | null;
  }> {
    try {
      const user = await this.getClerk().users.getUser(userId);
      return {
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.emailAddresses?.[0]?.emailAddress ?? null,
        imageUrl: user.imageUrl ?? null,
        lastSignInAt: user.lastSignInAt ? new Date(user.lastSignInAt) : null,
        createdAt: user.createdAt ? new Date(user.createdAt) : null,
        lastActiveAt: user.lastActiveAt ? new Date(user.lastActiveAt) : null,
      };
    } catch (e) {
      this.logger.warn(`Could not resolve Clerk user ${userId}: ${e}`);
      return {
        firstName: null,
        lastName: null,
        email: null,
        imageUrl: null,
        lastSignInAt: null,
        createdAt: null,
        lastActiveAt: null,
      };
    }
  }

  // ─── Clerk membership sync ─────────────────────────────────────────────

  /**
   * Syncs the local org_members table with Clerk's actual membership list.
   * Clerk is the source of truth — members added/removed via Clerk dashboard
   * are reflected here.
   */
  private async syncMembersFromClerk(orgId: string): Promise<OrgMemberEntity[]> {
    const clerk = this.getClerk();
    let clerkMembers: { userId: string; role: string; createdAt: number }[] = [];
    try {
      const { data } = await clerk.organizations.getOrganizationMembershipList({
        organizationId: orgId,
      });
      clerkMembers = data.map((m) => ({
        userId: m.publicUserData?.userId ?? '',
        role: m.role?.replace('org:', '') ?? 'member',
        createdAt: m.createdAt,
      })).filter((m) => m.userId);
    } catch (e) {
      this.logger.warn(`Could not fetch Clerk memberships for ${orgId}: ${e}`);
      // Fall back to local table
      return this.memberRepo.find({ where: { orgId }, order: { joinedAt: 'ASC' } });
    }

    const localMembers = await this.memberRepo.find({ where: { orgId } });
    const localByUserId = new Map(localMembers.map((m) => [m.userId, m]));
    const clerkUserIds = new Set(clerkMembers.map((m) => m.userId));

    // Add members that exist in Clerk but not locally
    for (const cm of clerkMembers) {
      if (!localByUserId.has(cm.userId)) {
        const role = cm.role === 'admin' ? OrgRole.ADMIN : cm.role === 'member' ? OrgRole.MEMBER : OrgRole.VIEWER;
        const entity = this.memberRepo.create({
          orgId,
          userId: cm.userId,
          role,
          joinedAt: new Date(cm.createdAt),
        });
        const saved = await this.memberRepo.save(entity);
        localByUserId.set(cm.userId, saved);
        this.logger.log(`Synced Clerk member ${cm.userId} → local org_members (role: ${role})`);
      }
    }

    // Remove local members that no longer exist in Clerk
    for (const local of localMembers) {
      if (!clerkUserIds.has(local.userId)) {
        await this.memberRepo.remove(local);
        localByUserId.delete(local.userId);
        this.logger.log(`Removed stale local member ${local.userId} (no longer in Clerk org)`);
      }
    }

    // Return in join order
    return Array.from(localByUserId.values()).sort(
      (a, b) => a.joinedAt.getTime() - b.joinedAt.getTime(),
    );
  }

  // ─── Enriched members ─────────────────────────────────────────────────

  async listMembersEnriched(orgId: string): Promise<EnrichedMemberDto[]> {
    const members = await this.syncMembersFromClerk(orgId);

    // Gather per-user doc counts + storage in one query
    const userStatsRaw: { userId: string; docCount: string; storageBytes: string }[] =
      await this.docRepo
        .createQueryBuilder('d')
        .innerJoin(FileEntity, 'f', 'f.id = d.fileId')
        .select('d.userId', 'userId')
        .addSelect('COUNT(*)', 'docCount')
        .addSelect('COALESCE(SUM(f.fileSize), 0)', 'storageBytes')
        .where('d.orgId = :orgId', { orgId })
        .groupBy('d.userId')
        .getRawMany();

    const statsMap = new Map(
      userStatsRaw.map((r) => [
        r.userId,
        { documentCount: parseInt(r.docCount, 10) || 0, storageBytes: parseInt(r.storageBytes, 10) || 0 },
      ]),
    );

    // Resolve Clerk user info in parallel
    const clerkInfos = await Promise.all(
      members.map((m) => this.resolveClerkUser(m.userId)),
    );

    return members.map((m, i) => {
      const clerk = clerkInfos[i];
      const stats = statsMap.get(m.userId) ?? { documentCount: 0, storageBytes: 0 };
      return {
        id: m.id,
        userId: m.userId,
        role: m.role,
        joinedAt: m.joinedAt,
        firstName: clerk.firstName,
        lastName: clerk.lastName,
        email: clerk.email,
        imageUrl: clerk.imageUrl,
        lastSignInAt: clerk.lastSignInAt,
        documentCount: stats.documentCount,
        storageBytes: stats.storageBytes,
      };
    });
  }

  async getMember(orgId: string, memberId: string): Promise<MemberDetailDto> {
    const member = await this.memberRepo.findOne({ where: { id: memberId, orgId } });
    if (!member) {
      throw new NotFoundException('Member not found in this organization');
    }

    const [clerk, userStats, recentDocs] = await Promise.all([
      this.resolveClerkUser(member.userId),

      this.docRepo
        .createQueryBuilder('d')
        .innerJoin(FileEntity, 'f', 'f.id = d.fileId')
        .select('COUNT(*)', 'docCount')
        .addSelect('COALESCE(SUM(f.fileSize), 0)', 'storageBytes')
        .where('d.orgId = :orgId AND d.userId = :userId', { orgId, userId: member.userId })
        .getRawOne() as Promise<{ docCount: string; storageBytes: string }>,

      this.docRepo.find({
        where: { orgId, userId: member.userId },
        order: { createdAt: 'DESC' },
        take: 10,
        select: ['id', 'docName', 'createdAt'],
      }),
    ]);

    return {
      id: member.id,
      userId: member.userId,
      role: member.role,
      joinedAt: member.joinedAt,
      firstName: clerk.firstName,
      lastName: clerk.lastName,
      email: clerk.email,
      imageUrl: clerk.imageUrl,
      lastSignInAt: clerk.lastSignInAt,
      createdAt: clerk.createdAt,
      lastActiveAt: clerk.lastActiveAt,
      documentCount: parseInt(userStats?.docCount, 10) || 0,
      storageBytes: parseInt(userStats?.storageBytes, 10) || 0,
      recentDocuments: recentDocs.map((d) => ({
        id: d.id,
        docName: d.docName,
        createdAt: d.createdAt,
      })),
    };
  }

  // ─── Invitations ──────────────────────────────────────────────────────

  async inviteMember(clerkOrgId: string, dto: InviteMemberDto, inviterUserId: string): Promise<InvitationDto> {
    const clerk = this.getClerk();
    const clerkRole = dto.role === OrgRole.ADMIN ? 'org:admin' : dto.role === OrgRole.MEMBER ? 'org:member' : 'org:member';

    this.logger.log(
      `Creating invitation: org=${clerkOrgId}, email=${dto.emailAddress}, role=${clerkRole}, inviter=${inviterUserId}`,
    );

    const invitation = await clerk.organizations.createOrganizationInvitation({
      organizationId: clerkOrgId,
      emailAddress: dto.emailAddress,
      role: clerkRole,
      inviterUserId,
    });

    this.logger.log(
      `Invitation created: id=${invitation.id}, status=${invitation.status}, email=${invitation.emailAddress}`,
    );

    return {
      id: invitation.id,
      emailAddress: invitation.emailAddress,
      role: invitation.role,
      status: invitation.status ?? 'pending',
      createdAt: new Date(invitation.createdAt),
    };
  }

  async listInvitations(clerkOrgId: string): Promise<InvitationDto[]> {
    const clerk = this.getClerk();
    const { data: invitations } = await clerk.organizations.getOrganizationInvitationList({
      organizationId: clerkOrgId,
    });

    return invitations.map((inv) => ({
      id: inv.id,
      emailAddress: inv.emailAddress,
      role: inv.role,
      status: inv.status ?? 'pending',
      createdAt: new Date(inv.createdAt),
    }));
  }

  async revokeInvitation(clerkOrgId: string, invitationId: string, requestingUserId: string): Promise<void> {
    const clerk = this.getClerk();
    try {
      await clerk.organizations.revokeOrganizationInvitation({
        organizationId: clerkOrgId,
        invitationId,
        requestingUserId,
      });
    } catch (e: any) {
      // Already accepted/revoked — treat as success
      if (e?.errors?.[0]?.code === 'organization_invitation_not_pending') {
        this.logger.warn(`Invitation ${invitationId} is no longer pending — ignoring revoke`);
        return;
      }
      throw e;
    }
  }
}
