import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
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
    @Body() body: { name?: string; isActive?: boolean; maxStorageBytes?: number },
  ) {
    return this.service.updateTenant(id, body);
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

  @Get('config')
  getSystemConfig() {
    return this.service.getSystemConfig();
  }
}
