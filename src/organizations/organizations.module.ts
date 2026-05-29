import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrganizationEntity } from './entities/organization.entity';
import { OrgMemberEntity } from './entities/org-member.entity';

@Module({
  imports: [TypeOrmModule.forFeature([OrganizationEntity, OrgMemberEntity])],
  exports: [TypeOrmModule],
})
export class OrganizationsModule {}
