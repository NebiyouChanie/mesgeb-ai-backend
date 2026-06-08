import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { UsageEventEntity, UsageEventType } from './entities/usage-event.entity';
import { TenantUsageEntity } from './entities/tenant-usage.entity';
import { AppConfigService } from '../config/config.service';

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

/**
 * Per-model pricing in USD per 1 million tokens.
 *
 * Override at startup via the MODEL_PRICES env var (JSON object):
 *   MODEL_PRICES='{"gemini-2.5-flash":{"input":0.15,"output":0.60}}'
 *
 * Models not listed here are assumed to be free (e.g. local Ollama models).
 */
type ModelPrice = { input: number; output: number };

const DEFAULT_PRICES: Record<string, ModelPrice> = {
  // Google Gemini
  'gemini-3-flash-preview':          { input: 0.50,  output: 3.00  },
  'gemini-3.1-flash-image-preview':  { input: 0.50,  output: 3.00  },
  'gemini-2.5-flash':                { input: 0.15,  output: 0.60  },
  'gemini-2.5-pro':                  { input: 1.25,  output: 10.00 },
  'gemini-2.0-flash':                { input: 0.10,  output: 0.40  },
  'gemini-1.5-flash':                { input: 0.075, output: 0.30  },
  'gemini-1.5-pro':                  { input: 1.25,  output: 5.00  },
  'gemini-embedding-001':            { input: 0.006, output: 0     },
  // OpenAI
  'gpt-4o':                { input: 2.50,  output: 10.00 },
  'gpt-4o-mini':           { input: 0.15,  output: 0.60  },
  'gpt-4.1':               { input: 2.00,  output: 8.00  },
  'gpt-4.1-mini':          { input: 0.40,  output: 1.60  },
  'gpt-4.1-nano':          { input: 0.10,  output: 0.40  },
  'o3-mini':               { input: 1.10,  output: 4.40  },
  // Anthropic
  'claude-sonnet-4-5':     { input: 3.00,  output: 15.00 },
  'claude-haiku-3-5':      { input: 0.80,  output: 4.00  },
  // DeepSeek
  'deepseek-chat':         { input: 0.27,  output: 1.10  },
  'deepseek-reasoner':     { input: 0.55,  output: 2.19  },
};

@Injectable()
export class UsageTrackingService {
  private readonly logger = new Logger(UsageTrackingService.name);
  private readonly prices: Record<string, ModelPrice>;

  constructor(
    @InjectRepository(UsageEventEntity)
    private readonly eventRepo: Repository<UsageEventEntity>,
    @InjectRepository(TenantUsageEntity)
    private readonly tenantUsageRepo: Repository<TenantUsageEntity>,
  ) {
    // Merge defaults with env overrides
    let envPrices: Record<string, ModelPrice> = {};
    if (process.env.MODEL_PRICES) {
      try {
        envPrices = JSON.parse(process.env.MODEL_PRICES);
      } catch {
        this.logger.warn('MODEL_PRICES env var is not valid JSON — using defaults only');
      }
    }
    this.prices = { ...DEFAULT_PRICES, ...envPrices };
    this.logger.log(`Model pricing loaded for ${Object.keys(this.prices).length} model(s)`);
  }

  /**
   * Compute cost in USD for a given model + token counts.
   * Returns 0 for unknown/local models.
   */
  computeCost(
    model: string | null | undefined,
    inputTokens: number | null | undefined,
    outputTokens: number | null | undefined,
    totalTokens: number | null | undefined,
  ): number {
    if (!model) return 0;
    const price = this.prices[model];
    if (!price) return 0;

    const inTok = inputTokens ?? 0;
    const outTok = outputTokens ?? 0;

    // If we have input/output split, use per-direction pricing
    if (inTok > 0 || outTok > 0) {
      return (inTok * price.input + outTok * price.output) / 1_000_000;
    }

    // Fallback: only totalTokens available (e.g. embeddings) — use input rate
    const total = totalTokens ?? 0;
    if (total > 0) {
      return (total * price.input) / 1_000_000;
    }

    return 0;
  }

  /**
   * Record a usage event and increment tenant counters.
   * Fire-and-forget safe — errors are logged but never thrown.
   */
  async trackUsage(params: TrackUsageParams): Promise<void> {
    try {
      const credits = params.creditsConsumed ?? 0;
      const tokens = params.totalTokens ?? 0;
      const costUsd = this.computeCost(
        params.model,
        params.inputTokens,
        params.outputTokens,
        params.totalTokens,
      );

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
        costUsd,
        sessionId: params.sessionId ?? null,
        documentId: params.documentId ?? null,
      });

      // 2. Increment tenant counters (upsert)
      if (credits > 0 || tokens > 0 || costUsd > 0) {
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
            existing.usedCostUsd = costUsd;
            existing.periodStart = periodStart;
          } else {
            existing.usedCredits += credits;
            existing.usedTokens += tokens;
            existing.usedCostUsd = Number(existing.usedCostUsd) + costUsd;
          }
          await this.tenantUsageRepo.save(existing);
        } else {
          await this.tenantUsageRepo.insert({
            orgId: params.orgId,
            usedCredits: credits,
            usedTokens: tokens,
            usedCostUsd: costUsd,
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

  /**
   * Reload pricing from AppConfigService DB overrides.
   * Called by SystemAdminService when modelPrices are updated via the admin UI.
   */
  refreshPrices(): void {
    const cfg = new AppConfigService();
    const dbPrices = cfg.modelPrices;
    if (dbPrices) {
      Object.assign(this.prices, dbPrices);
    }
    this.logger.log(`Model pricing refreshed — ${Object.keys(this.prices).length} model(s)`);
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
      .set({ usedCredits: 0, usedTokens: 0, usedCostUsd: 0, periodStart })
      .execute();

    this.logger.log(`Monthly usage reset: ${result.affected ?? 0} tenant(s) reset for period ${periodStart}`);
  }
}
