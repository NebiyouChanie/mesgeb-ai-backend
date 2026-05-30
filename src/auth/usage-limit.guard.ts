import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { OrganizationEntity } from '../organizations/entities/organization.entity';
import { UsageTrackingService } from '../usage/usage-tracking.service';

/**
 * Guard that checks whether the tenant has remaining monthly credits.
 * Apply to endpoints that consume credits (e.g. chat).
 *
 * Skips the check when:
 * - No orgId on the request (OrgRequiredGuard should catch this first)
 * - No organization record found (new/unknown org — allow by default)
 * - No plan assigned (unlimited)
 * - Plan has monthlyCredits = -1 (unlimited)
 */
@Injectable()
export class UsageLimitGuard implements CanActivate {
  private readonly logger = new Logger(UsageLimitGuard.name);

  constructor(
    @InjectRepository(OrganizationEntity)
    private readonly orgRepo: Repository<OrganizationEntity>,
    private readonly usageTracking: UsageTrackingService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const clerkOrgId: string | null = req.auth?.orgId;

    if (!clerkOrgId) return true;

    const org = await this.orgRepo.findOne({
      where: { clerkOrgId },
      relations: ['membershipPlan'],
    });

    if (!org?.membershipPlan) return true;

    const limit = org.membershipPlan.monthlyCredits;
    if (limit < 0) return true; // unlimited

    const hasCredits = await this.usageTracking.hasAvailableCredits(clerkOrgId, limit);

    if (!hasCredits) {
      this.logger.warn(
        `Org ${clerkOrgId} exceeded monthly credit limit (${limit})`,
      );
      throw new ForbiddenException(
        'Monthly credit limit reached. Please upgrade your plan or wait until the next billing period.',
      );
    }

    return true;
  }
}
