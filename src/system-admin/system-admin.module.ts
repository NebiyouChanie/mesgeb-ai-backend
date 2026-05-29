import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationEntity } from '../organizations/entities/organization.entity';
import { OrgMemberEntity } from '../organizations/entities/org-member.entity';
import { DocumentEntity } from '../documents/entities/document.entity';
import { FileEntity } from '../files/entities/file.entity';
import { AppConfigService } from '../config/config.service';
import { SystemAdminService } from './system-admin.service';
import { SystemAdminController } from './system-admin.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      OrganizationEntity,
      OrgMemberEntity,
      DocumentEntity,
      FileEntity,
    ]),
  ],
  controllers: [SystemAdminController],
  providers: [SystemAdminService, AppConfigService],
})
export class SystemAdminModule {}
