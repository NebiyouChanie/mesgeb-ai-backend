import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UsageEventEntity, UsageEventType } from './entities/usage-event.entity';
import { TenantUsageEntity } from './entities/tenant-usage.entity';

export interface TrackUsageParams {
  orgId: string;
  userId?: string | null;
  eventType: UsageEventType;
  creditsConsumed?: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  model?: string | null;
  sessionId?: string | null;
  documentId?: string | null;
}

@Injectable()
export class UsageTrackingService {
  private readonly logger = new Logger(UsageTrackingService.name);

  constructor(
    @InjectRepository(UsageEventEntity)
    private readonly eventRepo: Repository<UsageEventEntity>,
    @InjectRepository(TenantUsageEntity)
    private readonly tenantUsageRepo: Repository<TenantUsageEntity>,
  ) {}

  /**
   * Record a usage event and increment tenant counters.
   * Fire-and-forget safe — errors are logged but never thrown.
   */
  async trackUsage(params: TrackUsageParams): Promise<void> {
    try {
      const credits = params.creditsConsumed ?? 0;
      const tokens = params.totalTokens ?? 0;

      // 1. Insert the audit log entry
      await this.eventRepo.insert({
        orgId: params.orgId,
        userId: params.userId ?? null,
        eventType: params.eventType,
        creditsConsumed: credits,
        inputTokens: params.inputTokens ?? null,
        outputTokens: params.outputTokens ?? null,
        totalTokens: params.totalTokens ?? null,
        model: params.model ?? null,
        sessionId: params.sessionId ?? null,
        documentId: params.documentId ?? null,
      });

      // 2. Increment tenant counters (upsert)
      if (credits > 0 || tokens > 0) {
        const now = new Date();
        const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

        const existing = await this.tenantUsageRepo.findOne({
          where: { orgId: params.orgId },
        });

        if (existing) {
          // Check if we need to reset (new month)
          if (existing.periodStart !== periodStart) {
            existing.usedCredits = credits;
            existing.usedTokens = tokens;
            existing.periodStart = periodStart;
          } else {
            existing.usedCredits += credits;
            existing.usedTokens += tokens;
          }
          await this.tenantUsageRepo.save(existing);
        } else {
          await this.tenantUsageRepo.insert({
            orgId: params.orgId,
            usedCredits: credits,
            usedTokens: tokens,
            periodStart,
          });
        }
      }
    } catch (err) {
      this.logger.warn(`Failed to track usage: ${(err as Error).message}`);
    }
  }

  /**
   * Check whether a tenant has remaining credits this month.
   * Returns true if allowed (under limit or no limit set).
   */
  async hasAvailableCredits(orgId: string, monthlyCreditsLimit: number): Promise<boolean> {
    if (monthlyCreditsLimit < 0) return true; // -1 = unlimited

    const usage = await this.tenantUsageRepo.findOne({ where: { orgId } });
    if (!usage) return true; // no usage yet

    // Check if period is current month
    const now = new Date();
    const currentPeriod = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    if (usage.periodStart !== currentPeriod) return true; // stale period, effectively 0

    return usage.usedCredits < monthlyCreditsLimit;
  }

  /** Get current usage for a tenant. */
  async getTenantUsage(orgId: string): Promise<TenantUsageEntity | null> {
    return this.tenantUsageRepo.findOne({ where: { orgId } });
  }

  /**
   * Monthly reset — runs at midnight on the 1st of each month.
   * Resets all counters. Historical data stays in usage_events.
   */
  @Cron(CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT)
  async resetMonthlyCounters(): Promise<void> {
    const now = new Date();
    const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

    const result = await this.tenantUsageRepo
      .createQueryBuilder()
      .update()
      .set({ usedCredits: 0, usedTokens: 0, periodStart })
      .execute();

    this.logger.log(`Monthly usage reset: ${result.affected ?? 0} tenant(s) reset for period ${periodStart}`);
  }
}
