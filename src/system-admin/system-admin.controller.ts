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

  @Post('tenants')
  createTenant(
    @Body()
    body: {
      name: string;
      description?: string;
    },
  ) {
    return this.service.createTenant(body);
  }

  @Patch('tenants/:id')
  updateTenant(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string;
      description?: string | null;
      isActive?: boolean;
      maxStorageBytes?: number;
      membershipPlanId?: string | null;
    },
  ) {
    return this.service.updateTenant(id, body);
  }

  @Delete('tenants/:id')
  @HttpCode(204)
  deleteTenant(@Param('id') id: string) {
    return this.service.deleteTenant(id);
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

  @Get('tenants/:id/activity')
  getTenantActivity(
    @Param('id') id: string,
    @Query('days') days?: string,
  ) {
    return this.service.getTenantActivity(id, days ? parseInt(days, 10) || 30 : 30);
  }

  @Get('tenants/:id/user-stats')
  getTenantUserStats(@Param('id') id: string) {
    return this.service.getTenantUserStats(id);
  }

  @Get('activity')
  getActivityTrends(@Query('days') days?: string) {
    return this.service.getActivityTrends(days ? parseInt(days, 10) || 30 : 30);
  }

  @Get('config')
  getSystemConfig() {
    return this.service.getSystemConfig();
  }

  @Patch('config')
  updateSystemConfig(
    @Body()
    body: {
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
    },
  ) {
    return this.service.updateSystemConfig(body);
  }
}
