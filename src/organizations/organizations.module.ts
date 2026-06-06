import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationEntity } from './entities/organization.entity';
import { OrgMemberEntity } from './entities/org-member.entity';
import { DocumentEntity } from '../documents/entities/document.entity';
import { FileEntity } from '../files/entities/file.entity';
import { FileModule } from '../files/file.module';
import { OrgAdminService } from './org-admin.service';
import { OrgAdminController } from './org-admin.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      OrganizationEntity,
      OrgMemberEntity,
      DocumentEntity,
      FileEntity,
    ]),
    FileModule,
  ],
  controllers: [OrgAdminController],
  providers: [OrgAdminService],
  exports: [TypeOrmModule, OrgAdminService],
})
export class OrganizationsModule {}
