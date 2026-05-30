import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { OrgOptional } from '../auth/org-optional.decorator';
import { SystemAdminGuard } from '../auth/system-admin.guard';
import { SystemAdminService } from './system-admin.service';

@OrgOptional()
@UseGuards(SystemAdminGuard)
@Controller('system-admin')
export class SystemAdminController {
  constructor(private readonly service: SystemAdminService) {}

  // ─── Plans ────────────────────────────────────────────────────────────

  @Get('plans')
  listPlans() {
    return this.service.listPlans();
  }

  @Post('plans')
  createPlan(
    @Body()
    body: {
      name: string;
      description?: string;
      maxDocuments?: number;
      maxStorageBytes?: number;
      maxMembers?: number;
      monthlyCredits?: number;
      isDefault?: boolean;
    },
  ) {
    return this.service.createPlan(body);
  }

  @Patch('plans/:id')
  updatePlan(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      description?: string | null;
      maxDocuments?: number;
      maxStorageBytes?: number;
      maxMembers?: number;
      monthlyCredits?: number;
      isDefault?: boolean;
    },
  ) {
    return this.service.updatePlan(id, body);
  }

  @Delete('plans/:id')
  @HttpCode(204)
  deletePlan(@Param('id') id: string) {
    return this.service.deletePlan(id);
  }

  // ─── Tenants ──────────────────────────────────────────────────────────

  @Get('tenants')
  listTenants() {
    return this.service.listTenants();
  }

  @Get('tenants/:id')
  getTenant(@Param('id') id: string) {
    return this.service.getTenant(id);
  }

  @Patch('tenants/:id')
  updateTenant(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      isActive?: boolean;
      maxStorageBytes?: number;
      membershipPlanId?: string | null;
    },
  ) {
    return this.service.updateTenant(id, body);
  }

  @Get('tenants/:id/usage')
  getTenantUsage(@Param('id') id: string) {
    return this.service.getTenantUsageBreakdown(id);
  }

  @Patch('tenants/:id/settings')
  updateTenantSettings(
    @Param('id') id: string,
    @Body() body: {
      defaultIsPublic?: boolean;
      defaultAllowedRoles?: string[];
      defaultIngestionMethod?: 'auto' | 'vlm';
    },
  ) {
    return this.service.updateTenantSettings(id, body);
  }

  @Get('activity')
  getActivityTrends(@Query('weeks') weeks?: string) {
    return this.service.getActivityTrends(weeks ? parseInt(weeks, 10) || 4 : 4);
  }

  @Get('config')
  getSystemConfig() {
    return this.service.getSystemConfig();
  }
}
