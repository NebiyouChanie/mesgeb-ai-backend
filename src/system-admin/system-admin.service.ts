import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createClerkClient } from '@clerk/backend';
import { OrganizationEntity } from '../organizations/entities/organization.entity';
import { OrgMemberEntity } from '../organizations/entities/org-member.entity';
import { DocumentEntity } from '../documents/entities/document.entity';
import { FileEntity } from '../files/entities/file.entity';
import { AppConfigService } from '../config/config.service';

// ─── DTOs ───────────────────────────────────────────────────────────────────

export interface TenantListItem {
  id: string;
  name: string;
  clerkOrgId: string;
  isActive: boolean;
  memberCount: number;
  documentCount: number;
  storageUsedBytes: number;
  maxStorageBytes: number;
  createdAt: Date;
}

export interface TenantMember {
  id: string;
  userId: string;
  role: string;
  joinedAt: Date;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  imageUrl: string | null;
}

export interface TenantDetail {
  id: string;
  name: string;
  clerkOrgId: string;
  isActive: boolean;
  storageUsedBytes: number;
  maxStorageBytes: number;
  defaultIsPublic: boolean;
  defaultAllowedRoles: string[];
  defaultIngestionMethod: 'auto' | 'vlm';
  createdAt: Date;
  updatedAt: Date;
  memberCount: number;
  documentCount: number;
  totalChunks: number;
  members: TenantMember[];
  byStatus: { status: string; count: number }[];
}

// ─── Service ────────────────────────────────────────────────────────────────

@Injectable()
export class SystemAdminService {
  private readonly logger = new Logger(SystemAdminService.name);

  constructor(
    @InjectRepository(OrganizationEntity)
    private readonly orgRepo: Repository<OrganizationEntity>,
    @InjectRepository(OrgMemberEntity)
    private readonly memberRepo: Repository<OrgMemberEntity>,
    @InjectRepository(DocumentEntity)
    private readonly docRepo: Repository<DocumentEntity>,
    @InjectRepository(FileEntity)
    private readonly fileRepo: Repository<FileEntity>,
    private readonly config: AppConfigService,
  ) {}

  private getClerk() {
    return createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });
  }

  async listTenants(): Promise<TenantListItem[]> {
    const orgs = await this.orgRepo.find({ order: { createdAt: 'DESC' } });

    // Sync names from Clerk for orgs whose name still equals clerkOrgId (placeholder)
    await this.syncOrgNames(orgs);

    const results: TenantListItem[] = [];

    for (const org of orgs) {
      const [memberCount, documentCount] = await Promise.all([
        this.memberRepo.count({ where: { orgId: org.clerkOrgId } }),
        this.docRepo.count({ where: { orgId: org.clerkOrgId } }),
      ]);

      results.push({
        id: org.id,
        name: org.name,
        clerkOrgId: org.clerkOrgId,
        isActive: org.isActive,
        memberCount,
        documentCount,
        storageUsedBytes: Number(org.storageUsedBytes ?? 0),
        maxStorageBytes: Number(org.maxStorageBytes ?? 0),
        createdAt: org.createdAt,
      });
    }

    return results;
  }

  /** Fetch real names from Clerk for orgs whose name still equals clerkOrgId (placeholder). */
  private async syncOrgNames(orgs: OrganizationEntity[]): Promise<void> {
    const stale = orgs.filter((o) => o.name === o.clerkOrgId);
    if (stale.length === 0) return;

    try {
      const clerk = this.getClerk();
      await Promise.all(
        stale.map(async (org) => {
          try {
            const clerkOrg = await clerk.organizations.getOrganization({ organizationId: org.clerkOrgId });
            org.name = clerkOrg.name;
            await this.orgRepo.save(org);
            this.logger.log(`Synced org name for ${org.clerkOrgId} → "${clerkOrg.name}"`);
          } catch {
            // Clerk org may have been deleted — leave as-is
          }
        }),
      );
    } catch (e) {
      this.logger.warn(`Could not sync org names from Clerk: ${e}`);
    }
  }

  /** Resolve Clerk user profile. Returns null fields on failure. */
  private async resolveClerkUser(userId: string): Promise<{
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    imageUrl: string | null;
  }> {
    try {
      const clerk = this.getClerk();
      const user = await clerk.users.getUser(userId);
      return {
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.emailAddresses?.[0]?.emailAddress ?? null,
        imageUrl: user.imageUrl,
      };
    } catch {
      return { firstName: null, lastName: null, email: null, imageUrl: null };
    }
  }

  async getTenant(tenantId: string): Promise<TenantDetail> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) {
      throw new NotFoundException('Tenant not found');
    }

    const [members, docTotals, byStatusRaw] = await Promise.all([
      this.memberRepo.find({
        where: { orgId: org.clerkOrgId },
        order: { joinedAt: 'ASC' },
      }),

      this.docRepo
        .createQueryBuilder('d')
        .select('COUNT(*)', 'docCount')
        .addSelect('COALESCE(SUM(d.chunkCount), 0)', 'totalChunks')
        .where('d.orgId = :orgId', { orgId: org.clerkOrgId })
        .getRawOne(),

      this.docRepo
        .createQueryBuilder('d')
        .select('d.ingestionStatus', 'status')
        .addSelect('COUNT(*)', 'count')
        .where('d.orgId = :orgId', { orgId: org.clerkOrgId })
        .groupBy('d.ingestionStatus')
        .getRawMany() as Promise<{ status: string; count: string }[]>,
    ]);

    // Enrich members with Clerk user data
    const enrichedMembers: TenantMember[] = await Promise.all(
      members.map(async (m) => {
        const profile = await this.resolveClerkUser(m.userId);
        return {
          id: m.id,
          userId: m.userId,
          role: m.role,
          joinedAt: m.joinedAt,
          ...profile,
        };
      }),
    );

    return {
      id: org.id,
      name: org.name,
      clerkOrgId: org.clerkOrgId,
      isActive: org.isActive,
      storageUsedBytes: Number(org.storageUsedBytes ?? 0),
      maxStorageBytes: Number(org.maxStorageBytes ?? 0),
      defaultIsPublic: org.defaultIsPublic,
      defaultAllowedRoles: org.defaultAllowedRoles ?? [],
      defaultIngestionMethod: org.defaultIngestionMethod,
      createdAt: org.createdAt,
      updatedAt: org.updatedAt,
      memberCount: members.length,
      documentCount: parseInt(docTotals?.docCount, 10) || 0,
      totalChunks: parseInt(docTotals?.totalChunks, 10) || 0,
      members: enrichedMembers,
      byStatus: byStatusRaw.map((r) => ({
        status: r.status,
        count: parseInt(r.count, 10) || 0,
      })),
    };
  }

  async updateTenant(
    tenantId: string,
    patch: { name?: string; isActive?: boolean; maxStorageBytes?: number },
  ): Promise<TenantDetail> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) {
      throw new NotFoundException('Tenant not found');
    }

    if (patch.name !== undefined) org.name = patch.name;
    if (patch.isActive !== undefined) org.isActive = patch.isActive;
    if (patch.maxStorageBytes !== undefined) org.maxStorageBytes = patch.maxStorageBytes;

    await this.orgRepo.save(org);
    this.logger.log(`System admin updated tenant ${tenantId}`);

    return this.getTenant(tenantId);
  }

  async updateTenantSettings(
    tenantId: string,
    patch: {
      defaultIsPublic?: boolean;
      defaultAllowedRoles?: string[];
      defaultIngestionMethod?: 'auto' | 'vlm';
    },
  ): Promise<TenantDetail> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) {
      throw new NotFoundException('Tenant not found');
    }

    if (patch.defaultIsPublic !== undefined) org.defaultIsPublic = patch.defaultIsPublic;
    if (patch.defaultAllowedRoles !== undefined) org.defaultAllowedRoles = patch.defaultAllowedRoles;
    if (patch.defaultIngestionMethod !== undefined) org.defaultIngestionMethod = patch.defaultIngestionMethod;

    await this.orgRepo.save(org);
    this.logger.log(`System admin updated settings for tenant ${tenantId}`);

    return this.getTenant(tenantId);
  }

  getSystemConfig() {
    return {
      llmModel: this.config.llmModel,
      embeddingModel: this.config.embeddingModel,
      vlmEnabled: this.config.vlmEnabled,
      vlmModel: this.config.vlmModel,
      cohereEnabled: this.config.cohereEnabled,
      cohereRerankModel: this.config.cohereRerankModel,
      faithfulnessCheckEnabled: this.config.faithfulnessCheckEnabled,
      faithfulnessModel: this.config.faithfulnessModel,
      parentChunkSize: this.config.parentChunkSize,
      childChunkSize: this.config.childChunkSize,
      childChunkOverlap: this.config.childChunkOverlap,
      topKRetrieval: this.config.topKRetrieval,
      topNToLLM: this.config.topNToLLM,
      minChunkScore: this.config.minChunkScore,
      rerankerMinScore: this.config.rerankerMinScore,
      scanPreprocessingEnabled: this.config.scanPreprocessingEnabled,
    };
  }
}
