import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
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
}

export interface UpdateOrgSettingsDto {
  name?: string;
  defaultIsPublic?: boolean;
  defaultAllowedRoles?: string[];
  defaultIngestionMethod?: 'auto' | 'vlm';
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
      org = this.orgRepo.create({
        clerkOrgId,
        name: clerkOrgId, // placeholder — admin can rename in settings
      });
      org = await this.orgRepo.save(org);
      this.logger.log(`Auto-created organization row for ${clerkOrgId}`);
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
    };
  }

  async updateSettings(orgId: string, patch: UpdateOrgSettingsDto): Promise<OrgSettingsDto> {
    const org = await this.findOrCreateOrg(orgId);

    if (patch.name !== undefined) org.name = patch.name;
    if (patch.defaultIsPublic !== undefined) org.defaultIsPublic = patch.defaultIsPublic;
    if (patch.defaultAllowedRoles !== undefined) org.defaultAllowedRoles = patch.defaultAllowedRoles;
    if (patch.defaultIngestionMethod !== undefined) org.defaultIngestionMethod = patch.defaultIngestionMethod;

    const saved = await this.orgRepo.save(org);
    this.logger.log(`Updated settings for org ${orgId}`);

    return {
      name: saved.name,
      defaultIsPublic: saved.defaultIsPublic,
      defaultAllowedRoles: saved.defaultAllowedRoles ?? [],
      defaultIngestionMethod: saved.defaultIngestionMethod,
    };
  }
}
