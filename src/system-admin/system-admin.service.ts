import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Not, Repository } from 'typeorm';
import { createClerkClient } from '@clerk/backend';
import { OrganizationEntity } from '../organizations/entities/organization.entity';
import { OrgMemberEntity } from '../organizations/entities/org-member.entity';
import { DocumentEntity } from '../documents/entities/document.entity';
import { FileEntity } from '../files/entities/file.entity';
import { MembershipPlanEntity } from './entities/membership-plan.entity';
import { SystemSettingsEntity } from './entities/system-settings.entity';
import { AppConfigService } from '../config/config.service';
import { UsageTrackingService } from '../usage/usage-tracking.service';
import { UsageEventEntity } from '../usage/entities/usage-event.entity';
import { ChatMessageEntity } from '../chat/entities/chat-message.entity';
import { ChatSessionEntity } from '../chat/entities/chat-session.entity';

// ─── DTOs ───────────────────────────────────────────────────────────────────

export interface PlanDto {
  id: string;
  name: string;
  description: string | null;
  maxDocuments: number;
  maxStorageBytes: number;
  maxMembers: number;
  monthlyCredits: number;
  isDefault: boolean;
  tenantCount?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantListItem {
  id: string;
  name: string;
  description: string | null;
  clerkOrgId: string;
  isActive: boolean;
  memberCount: number;
  planId: string | null;
  planName: string | null;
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
  plan: PlanDto | null;
  usage: {
    usedCredits: number;
    usedTokens: number;
    usedCostUsd: number;
    monthlyCreditsLimit: number;
    periodStart: string | null;
  } | null;
}

// ─── Service ────────────────────────────────────────────────────────────────

@Injectable()
export class SystemAdminService implements OnModuleInit {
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
    @InjectRepository(MembershipPlanEntity)
    private readonly planRepo: Repository<MembershipPlanEntity>,
    @InjectRepository(SystemSettingsEntity)
    private readonly settingsRepo: Repository<SystemSettingsEntity>,
    @InjectRepository(UsageEventEntity)
    private readonly usageEventRepo: Repository<UsageEventEntity>,
    @InjectRepository(ChatMessageEntity)
    private readonly chatMsgRepo: Repository<ChatMessageEntity>,
    @InjectRepository(ChatSessionEntity)
    private readonly chatSessionRepo: Repository<ChatSessionEntity>,
    private readonly config: AppConfigService,
    private readonly usageTracking: UsageTrackingService,
  ) {}

  /** Load DB settings into AppConfigService static cache on startup. */
  async onModuleInit(): Promise<void> {
    await this.loadSystemSettings();
  }

  private async loadSystemSettings(): Promise<void> {
    try {
      const row = await this.settingsRepo.findOne({ where: {} });
      if (row) {
        AppConfigService.setDbOverrides({
          llmModel: row.llmModel,
          embeddingModel: row.embeddingModel,
          vlmModel: row.vlmModel,
          faithfulnessModel: row.faithfulnessModel,
          cohereRerankModel: row.cohereRerankModel,
          vlmEnabled: row.vlmEnabled,
          faithfulnessCheckEnabled: row.faithfulnessCheckEnabled,
          cohereEnabled: row.cohereEnabled,
          scanPreprocessingEnabled: row.scanPreprocessingEnabled,
          parentChunkSize: row.parentChunkSize,
          parentChunkOverlap: row.parentChunkOverlap,
          childChunkSize: row.childChunkSize,
          childChunkOverlap: row.childChunkOverlap,
          topKRetrieval: row.topKRetrieval,
          topNToLLM: row.topNToLLM,
          minChunkScore: row.minChunkScore,
          rerankerMinScore: row.rerankerMinScore,
          modelPrices: row.modelPrices,
        });
        this.logger.log('System settings loaded from database');
      }
    } catch (err) {
      this.logger.warn(`Could not load system settings from DB: ${(err as Error).message}`);
    }
  }

  // ─── Plans ──────────────────────────────────────────────────────────────

  async listPlans(): Promise<PlanDto[]> {
    const plans = await this.planRepo.find({ order: { createdAt: 'ASC' } });
    const counts = await this.orgRepo
      .createQueryBuilder('o')
      .select('o.membershipPlanId', 'planId')
      .addSelect('COUNT(*)', 'count')
      .where('o.membershipPlanId IS NOT NULL')
      .groupBy('o.membershipPlanId')
      .getRawMany<{ planId: string; count: string }>();

    const countMap = new Map(counts.map((c) => [c.planId, parseInt(c.count, 10)]));

    return plans.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      maxDocuments: p.maxDocuments,
      maxStorageBytes: Number(p.maxStorageBytes),
      maxMembers: p.maxMembers,
      monthlyCredits: p.monthlyCredits,
      isDefault: p.isDefault,
      tenantCount: countMap.get(p.id) ?? 0,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));
  }

  async createPlan(dto: {
    name: string;
    description?: string;
    maxDocuments?: number;
    maxStorageBytes?: number;
    maxMembers?: number;
    monthlyCredits?: number;
    isDefault?: boolean;
  }): Promise<PlanDto> {
    const existing = await this.planRepo.findOne({ where: { name: dto.name } });
    if (existing) throw new ConflictException(`Plan "${dto.name}" already exists`);

    if (dto.isDefault) {
      await this.planRepo.update({ isDefault: true }, { isDefault: false });
    }

    const plan = this.planRepo.create({
      name: dto.name,
      description: dto.description ?? null,
      maxDocuments: dto.maxDocuments ?? 100,
      maxStorageBytes: dto.maxStorageBytes ?? 0,
      maxMembers: dto.maxMembers ?? -1,
      monthlyCredits: dto.monthlyCredits ?? -1,
      isDefault: dto.isDefault ?? false,
    });
    const saved = await this.planRepo.save(plan);
    this.logger.log(`Created plan "${saved.name}" (${saved.id})`);

    return {
      id: saved.id,
      name: saved.name,
      description: saved.description,
      maxDocuments: saved.maxDocuments,
      maxStorageBytes: Number(saved.maxStorageBytes),
      maxMembers: saved.maxMembers,
      monthlyCredits: saved.monthlyCredits,
      isDefault: saved.isDefault,
      tenantCount: 0,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    };
  }

  async updatePlan(
    planId: string,
    dto: {
      name?: string;
      description?: string | null;
      maxDocuments?: number;
      maxStorageBytes?: number;
      maxMembers?: number;
      monthlyCredits?: number;
      isDefault?: boolean;
    },
  ): Promise<PlanDto> {
    const plan = await this.planRepo.findOne({ where: { id: planId } });
    if (!plan) throw new NotFoundException('Plan not found');

    if (dto.name !== undefined && dto.name !== plan.name) {
      const dup = await this.planRepo.findOne({ where: { name: dto.name, id: Not(planId) } });
      if (dup) throw new ConflictException(`Plan "${dto.name}" already exists`);
      plan.name = dto.name;
    }
    if (dto.description !== undefined) plan.description = dto.description;
    if (dto.maxDocuments !== undefined) plan.maxDocuments = dto.maxDocuments;
    if (dto.maxStorageBytes !== undefined) plan.maxStorageBytes = dto.maxStorageBytes;
    if (dto.maxMembers !== undefined) plan.maxMembers = dto.maxMembers;
    if (dto.monthlyCredits !== undefined) plan.monthlyCredits = dto.monthlyCredits;
    if (dto.isDefault !== undefined) {
      if (dto.isDefault && !plan.isDefault) {
        await this.planRepo.update({ isDefault: true }, { isDefault: false });
      }
      plan.isDefault = dto.isDefault;
    }

    const saved = await this.planRepo.save(plan);
    this.logger.log(`Updated plan "${saved.name}" (${saved.id})`);

    const tenantCount = await this.orgRepo.count({ where: { membershipPlanId: planId } });
    return {
      id: saved.id,
      name: saved.name,
      description: saved.description,
      maxDocuments: saved.maxDocuments,
      maxStorageBytes: Number(saved.maxStorageBytes),
      maxMembers: saved.maxMembers,
      monthlyCredits: saved.monthlyCredits,
      isDefault: saved.isDefault,
      tenantCount,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    };
  }

  async deletePlan(planId: string): Promise<void> {
    const plan = await this.planRepo.findOne({ where: { id: planId } });
    if (!plan) throw new NotFoundException('Plan not found');

    const tenantCount = await this.orgRepo.count({ where: { membershipPlanId: planId } });
    if (tenantCount > 0) {
      throw new BadRequestException(
        `Cannot delete plan "${plan.name}" — ${tenantCount} tenant(s) are still assigned to it.`,
      );
    }

    await this.planRepo.remove(plan);
    this.logger.log(`Deleted plan "${plan.name}" (${planId})`);
  }

  private getClerk() {
    return createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });
  }

  async createTenant(dto: {
    name: string;
    description?: string;
  }): Promise<TenantListItem> {
    // Create org in Clerk first (source of truth)
    const clerk = this.getClerk();
    const clerkOrg = await clerk.organizations.createOrganization({
      name: dto.name,
    });

    const existing = await this.orgRepo.findOne({ where: { clerkOrgId: clerkOrg.id } });
    if (existing) throw new ConflictException(`Tenant with Clerk ID "${clerkOrg.id}" already exists`);

    const org = this.orgRepo.create({
      name: dto.name,
      description: dto.description ?? null,
      clerkOrgId: clerkOrg.id,
    });
    const saved = await this.orgRepo.save(org);
    this.logger.log(`Created tenant "${saved.name}" (clerk: ${clerkOrg.id}, local: ${saved.id})`);

    return {
      id: saved.id,
      name: saved.name,
      description: saved.description ?? null,
      clerkOrgId: saved.clerkOrgId,
      isActive: saved.isActive,
      memberCount: 0,
      planId: null,
      planName: null,
      createdAt: saved.createdAt,
    };
  }

  async deleteTenant(tenantId: string): Promise<void> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) throw new NotFoundException('Tenant not found');

    const docCount = await this.docRepo.count({ where: { orgId: org.clerkOrgId } });
    if (docCount > 0) {
      throw new BadRequestException(
        `Cannot delete tenant "${org.name}" — it still has ${docCount} document(s). Remove all documents first.`,
      );
    }

    // Clean up related data
    await this.memberRepo.delete({ orgId: org.clerkOrgId });
    await this.usageEventRepo.delete({ orgId: org.clerkOrgId });
    await this.chatSessionRepo.delete({ orgId: org.clerkOrgId });
    await this.orgRepo.remove(org);
    this.logger.log(`Deleted tenant "${org.name}" (${tenantId})`);
  }

  async listTenants(): Promise<TenantListItem[]> {
    const orgs = await this.orgRepo.find({
      order: { createdAt: 'DESC' },
      relations: ['membershipPlan'],
    });

    // Sync names from Clerk for orgs whose name still equals clerkOrgId (placeholder)
    await this.syncOrgNames(orgs);

    // Fetch all member counts in a single query instead of N+1
    const memberCounts = await this.memberRepo
      .createQueryBuilder('m')
      .select('m.orgId', 'orgId')
      .addSelect('COUNT(*)', 'count')
      .groupBy('m.orgId')
      .getRawMany<{ orgId: string; count: string }>();
    const memberCountMap = new Map(
      memberCounts.map((m) => [m.orgId, parseInt(m.count, 10)]),
    );

    const results: TenantListItem[] = orgs.map((org) => ({
      id: org.id,
      name: org.name,
      description: org.description ?? null,
      clerkOrgId: org.clerkOrgId,
      isActive: org.isActive,
      memberCount: memberCountMap.get(org.clerkOrgId) ?? 0,
      planId: org.membershipPlanId,
      planName: org.membershipPlan?.name ?? null,
      createdAt: org.createdAt,
    }));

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
    const org = await this.orgRepo.findOne({
      where: { id: tenantId },
      relations: ['membershipPlan'],
    });
    if (!org) {
      throw new NotFoundException('Tenant not found');
    }

    const [members, docTotals, byStatusRaw, tenantUsage] = await Promise.all([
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

      this.usageTracking.getTenantUsage(org.clerkOrgId),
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
      plan: org.membershipPlan
        ? {
            id: org.membershipPlan.id,
            name: org.membershipPlan.name,
            description: org.membershipPlan.description,
            maxDocuments: org.membershipPlan.maxDocuments,
            maxStorageBytes: Number(org.membershipPlan.maxStorageBytes),
            maxMembers: org.membershipPlan.maxMembers,
            monthlyCredits: org.membershipPlan.monthlyCredits,
            isDefault: org.membershipPlan.isDefault,
            createdAt: org.membershipPlan.createdAt,
            updatedAt: org.membershipPlan.updatedAt,
          }
        : null,
      usage: tenantUsage
        ? {
            usedCredits: tenantUsage.usedCredits,
            usedTokens: tenantUsage.usedTokens,
            usedCostUsd: Number(tenantUsage.usedCostUsd) || 0,
            monthlyCreditsLimit: org.membershipPlan?.monthlyCredits ?? -1,
            periodStart: tenantUsage.periodStart,
          }
        : {
            usedCredits: 0,
            usedTokens: 0,
            usedCostUsd: 0,
            monthlyCreditsLimit: org.membershipPlan?.monthlyCredits ?? -1,
            periodStart: null,
          },
    };
  }

  async updateTenant(
    tenantId: string,
    patch: {
      name?: string;
      description?: string | null;
      isActive?: boolean;
      maxStorageBytes?: number;
      membershipPlanId?: string | null;
    },
  ): Promise<TenantDetail> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) {
      throw new NotFoundException('Tenant not found');
    }

    if (patch.name !== undefined) org.name = patch.name;
    if (patch.description !== undefined) org.description = patch.description;
    if (patch.isActive !== undefined) org.isActive = patch.isActive;
    if (patch.maxStorageBytes !== undefined) org.maxStorageBytes = patch.maxStorageBytes;

    if (patch.membershipPlanId !== undefined) {
      if (patch.membershipPlanId !== null) {
        const plan = await this.planRepo.findOne({ where: { id: patch.membershipPlanId } });
        if (!plan) throw new NotFoundException('Plan not found');
      }
      org.membershipPlanId = patch.membershipPlanId;
    }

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

  async getTenantUsageBreakdown(tenantId: string): Promise<{
    byEventType: { eventType: string; count: number; totalTokens: number; totalCredits: number; totalCost: number }[];
    recentEvents: UsageEventEntity[];
  }> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) throw new NotFoundException('Tenant not found');

    const now = new Date();
    const periodStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [byEventType, recentEvents] = await Promise.all([
      this.usageEventRepo
        .createQueryBuilder('e')
        .select('e.eventType', 'eventType')
        .addSelect('COUNT(*)', 'count')
        .addSelect('COALESCE(SUM(e.totalTokens), 0)', 'totalTokens')
        .addSelect('COALESCE(SUM(e.creditsConsumed), 0)', 'totalCredits')
        .addSelect('COALESCE(SUM(e.costUsd), 0)', 'totalCost')
        .where('e.orgId = :orgId', { orgId: org.clerkOrgId })
        .andWhere('e.createdAt >= :periodStart', { periodStart })
        .groupBy('e.eventType')
        .getRawMany(),

      this.usageEventRepo.find({
        where: { orgId: org.clerkOrgId },
        order: { createdAt: 'DESC' },
        take: 50,
      }),
    ]);

    return {
      byEventType: byEventType.map((r) => ({
        eventType: r.eventType,
        count: parseInt(r.count, 10) || 0,
        totalTokens: parseInt(r.totalTokens, 10) || 0,
        totalCredits: parseInt(r.totalCredits, 10) || 0,
        totalCost: parseFloat(r.totalCost) || 0,
      })),
      recentEvents,
    };
  }

  async getTenantActivity(tenantId: string, days = 30): Promise<{
    series: { date: string; total: number; byType: Record<string, number> }[];
    logs: {
      id: string;
      userId: string | null;
      eventType: string;
      creditsConsumed: number;
      totalTokens: number | null;
      costUsd: number;
      model: string | null;
      sessionId: string | null;
      createdAt: Date;
    }[];
  }> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) throw new NotFoundException('Tenant not found');

    const since = new Date();
    since.setDate(since.getDate() - (days - 1));
    since.setHours(0, 0, 0, 0);

    const logs = await this.usageEventRepo.find({
      where: { orgId: org.clerkOrgId },
      order: { createdAt: 'DESC' },
      take: 100,
    });

    // Build day map from logs within the range
    const toKey = (d: Date): string =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const dayMap = new Map<string, Record<string, number>>();
    for (const log of logs) {
      const logDate = new Date(log.createdAt);
      if (logDate < since) continue;
      const key = toKey(logDate);
      const bucket = dayMap.get(key) ?? {};
      bucket[log.eventType] = (bucket[log.eventType] ?? 0) + 1;
      dayMap.set(key, bucket);
    }

    // Generate continuous series
    const series: { date: string; total: number; byType: Record<string, number> }[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(since.getFullYear(), since.getMonth(), since.getDate() + i);
      const dateStr = toKey(d);
      const byType = dayMap.get(dateStr) ?? {};
      const total = Object.values(byType).reduce((s, v) => s + v, 0);
      series.push({ date: dateStr, total, byType });
    }

    return {
      series,
      logs: logs.map((l) => ({
        id: l.id,
        userId: l.userId,
        eventType: l.eventType,
        creditsConsumed: l.creditsConsumed,
        totalTokens: l.totalTokens,
        costUsd: Number(l.costUsd) || 0,
        model: l.model,
        sessionId: l.sessionId,
        createdAt: l.createdAt,
      })),
    };
  }

  async getTenantUserStats(tenantId: string): Promise<{
    userId: string;
    actionsCount: number;
    totalTokens: number;
    totalCost: number;
    lastActionAt: string | null;
  }[]> {
    const org = await this.orgRepo.findOne({ where: { id: tenantId } });
    if (!org) throw new NotFoundException('Tenant not found');

    const raw = await this.usageEventRepo
      .createQueryBuilder('e')
      .select('e.userId', 'userId')
      .addSelect('COUNT(*)', 'actionsCount')
      .addSelect('COALESCE(SUM(e.totalTokens), 0)', 'totalTokens')
      .addSelect('COALESCE(SUM(e.costUsd), 0)', 'totalCost')
      .addSelect('MAX(e.createdAt)', 'lastActionAt')
      .where('e.orgId = :orgId', { orgId: org.clerkOrgId })
      .andWhere('e.userId IS NOT NULL')
      .groupBy('e.userId')
      .orderBy('actionsCount', 'DESC')
      .getRawMany();

    return raw.map((r) => ({
      userId: r.userId,
      actionsCount: parseInt(r.actionsCount, 10) || 0,
      totalTokens: parseInt(r.totalTokens, 10) || 0,
      totalCost: parseFloat(r.totalCost) || 0,
      lastActionAt: r.lastActionAt ? new Date(r.lastActionAt).toISOString() : null,
    }));
  }

  async getActivityTrends(days = 30): Promise<{
    daily: {
      date: string;
      chats: number;
      tokens: number;
      documents: number;
      activeTenants: number;
    }[];
    summary: {
      totalChats: number;
      totalTokens: number;
      totalDocuments: number;
      activeTenants: number;
    };
  }> {
    const since = new Date();
    since.setDate(since.getDate() - (days - 1));
    since.setHours(0, 0, 0, 0);

    // Normalize date keys — MySQL DATE() may return Date objects or strings
    const toKey = (v: unknown): string => {
      if (v instanceof Date) {
        return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
      }
      return String(v).slice(0, 10);
    };

    // Run all 4 independent queries in parallel
    const [chatsDaily, tokensDaily, docsDaily, totalActiveTenants] = await Promise.all([
      this.chatMsgRepo
        .createQueryBuilder('m')
        .innerJoin(ChatSessionEntity, 's', 's.id = m.sessionId')
        .select('DATE(m.createdAt)', 'date')
        .addSelect('COUNT(*)', 'chats')
        .addSelect('COUNT(DISTINCT s.orgId)', 'activeTenants')
        .where('m.role = :role', { role: 'human' })
        .andWhere('m.createdAt >= :since', { since })
        .groupBy('DATE(m.createdAt)')
        .orderBy('date', 'ASC')
        .getRawMany(),

      this.usageEventRepo
        .createQueryBuilder('e')
        .select('DATE(e.createdAt)', 'date')
        .addSelect('COALESCE(SUM(e.totalTokens), 0)', 'tokens')
        .where('e.createdAt >= :since', { since })
        .groupBy('DATE(e.createdAt)')
        .orderBy('date', 'ASC')
        .getRawMany(),

      this.docRepo
        .createQueryBuilder('d')
        .select('DATE(d.createdAt)', 'date')
        .addSelect('COUNT(*)', 'count')
        .where('d.createdAt >= :since', { since })
        .groupBy('DATE(d.createdAt)')
        .getRawMany(),

      this.chatMsgRepo
        .createQueryBuilder('m')
        .innerJoin(ChatSessionEntity, 's', 's.id = m.sessionId')
        .select('COUNT(DISTINCT s.orgId)', 'count')
        .where('m.role = :role', { role: 'human' })
        .andWhere('m.createdAt >= :since', { since })
        .getRawOne()
        .then((r) => parseInt(r?.count, 10) || 0),
    ]);

    const chatsMap = new Map(
      chatsDaily.map((c) => [toKey(c.date), {
        chats: parseInt(c.chats, 10) || 0,
        activeTenants: parseInt(c.activeTenants, 10) || 0,
      }]),
    );
    const tokensMap = new Map(tokensDaily.map((t) => [toKey(t.date), parseInt(t.tokens, 10) || 0]));
    const docsMap = new Map(docsDaily.map((d) => [toKey(d.date), parseInt(d.count, 10) || 0]));

    // Build a complete date range (fill gaps with 0)
    const daily: { date: string; chats: number; tokens: number; documents: number; activeTenants: number }[] = [];

    for (let i = 0; i < days; i++) {
      const d = new Date(since.getFullYear(), since.getMonth(), since.getDate() + i);
      const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const chatData = chatsMap.get(dateStr);
      daily.push({
        date: dateStr,
        chats: chatData?.chats ?? 0,
        tokens: tokensMap.get(dateStr) ?? 0,
        documents: docsMap.get(dateStr) ?? 0,
        activeTenants: chatData?.activeTenants ?? 0,
      });
    }

    const summary = {
      totalChats: daily.reduce((s, d) => s + d.chats, 0),
      totalTokens: daily.reduce((s, d) => s + d.tokens, 0),
      totalDocuments: daily.reduce((s, d) => s + d.documents, 0),
      activeTenants: totalActiveTenants,
    };

    return { daily, summary };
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
      parentChunkOverlap: this.config.parentChunkOverlap,
      childChunkSize: this.config.childChunkSize,
      childChunkOverlap: this.config.childChunkOverlap,
      topKRetrieval: this.config.topKRetrieval,
      topNToLLM: this.config.topNToLLM,
      minChunkScore: this.config.minChunkScore,
      rerankerMinScore: this.config.rerankerMinScore,
      scanPreprocessingEnabled: this.config.scanPreprocessingEnabled,
      modelPrices: this.config.modelPrices,
    };
  }

  async updateSystemConfig(patch: {
    llmModel?: string;
    embeddingModel?: string;
    vlmModel?: string;
    faithfulnessModel?: string;
    cohereRerankModel?: string;
    vlmEnabled?: boolean;
    faithfulnessCheckEnabled?: boolean;
    cohereEnabled?: boolean;
    scanPreprocessingEnabled?: boolean;
    parentChunkSize?: number;
    parentChunkOverlap?: number;
    childChunkSize?: number;
    childChunkOverlap?: number;
    topKRetrieval?: number;
    topNToLLM?: number;
    minChunkScore?: number;
    rerankerMinScore?: number;
    modelPrices?: Record<string, { input: number; output: number }>;
  }): Promise<ReturnType<SystemAdminService['getSystemConfig']>> {
    // Find or create the single settings row
    let row = await this.settingsRepo.findOne({ where: {} });
    if (!row) {
      row = this.settingsRepo.create({});
      row = await this.settingsRepo.save(row);
    }

    // Apply each field from the patch
    if (patch.llmModel !== undefined) row.llmModel = patch.llmModel;
    if (patch.embeddingModel !== undefined) row.embeddingModel = patch.embeddingModel;
    if (patch.vlmModel !== undefined) row.vlmModel = patch.vlmModel;
    if (patch.faithfulnessModel !== undefined) row.faithfulnessModel = patch.faithfulnessModel;
    if (patch.cohereRerankModel !== undefined) row.cohereRerankModel = patch.cohereRerankModel;
    if (patch.vlmEnabled !== undefined) row.vlmEnabled = patch.vlmEnabled;
    if (patch.faithfulnessCheckEnabled !== undefined) row.faithfulnessCheckEnabled = patch.faithfulnessCheckEnabled;
    if (patch.cohereEnabled !== undefined) row.cohereEnabled = patch.cohereEnabled;
    if (patch.scanPreprocessingEnabled !== undefined) row.scanPreprocessingEnabled = patch.scanPreprocessingEnabled;
    if (patch.parentChunkSize !== undefined) row.parentChunkSize = patch.parentChunkSize;
    if (patch.parentChunkOverlap !== undefined) row.parentChunkOverlap = patch.parentChunkOverlap;
    if (patch.childChunkSize !== undefined) row.childChunkSize = patch.childChunkSize;
    if (patch.childChunkOverlap !== undefined) row.childChunkOverlap = patch.childChunkOverlap;
    if (patch.topKRetrieval !== undefined) row.topKRetrieval = patch.topKRetrieval;
    if (patch.topNToLLM !== undefined) row.topNToLLM = patch.topNToLLM;
    if (patch.minChunkScore !== undefined) row.minChunkScore = patch.minChunkScore;
    if (patch.rerankerMinScore !== undefined) row.rerankerMinScore = patch.rerankerMinScore;
    if (patch.modelPrices !== undefined) row.modelPrices = patch.modelPrices;

    await this.settingsRepo.save(row);

    // Refresh the in-memory cache
    await this.loadSystemSettings();

    // Also refresh pricing in UsageTrackingService if modelPrices changed
    if (patch.modelPrices !== undefined) {
      this.usageTracking.refreshPrices();
    }

    this.logger.log('System settings updated');
    return this.getSystemConfig();
  }
}
