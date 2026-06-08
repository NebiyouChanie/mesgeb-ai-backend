import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { APP_GUARD } from '@nestjs/core';
import { AppConfigModule } from './config/config.module';
import { SharedModule } from './shared/shared.module';
import { VectorstoreModule } from './vectorstore/vectorstore.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { AgentModule } from './agent/agent.module';
import { DocumentsModule } from './documents/documents.module';
import { ChatModule } from './chat/chat.module';
import { AuthModule } from './auth/auth.module';
import { AuthMiddleware } from './auth/auth.middleware';
import { OrgRequiredGuard } from './auth/org-required.guard';
import { PermissionGuard } from './auth/permission.guard';
import { HealthzController } from './healthz.controller';
import { DocumentEntity } from './documents/entities/document.entity';
import { DocumentFolderEntity } from './documents/entities/document-folder.entity';
import { ChatSessionEntity } from './chat/entities/chat-session.entity';
import { ChatMessageEntity } from './chat/entities/chat-message.entity';
import { ChatRatingEntity } from './chat/entities/chat-rating.entity';
import { FileEntity } from './files/entities/file.entity';
import { FileModule } from './files/file.module';
import { HitlReviewEntity } from './hitl/entities/hitl-review.entity';
import { HitlModule } from './hitl/hitl.module';
import { QueryModule } from './query/query.module';
import { TranscriptionModule } from './transcription/transcription.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { SystemAdminModule } from './system-admin/system-admin.module';
import { OrganizationEntity } from './organizations/entities/organization.entity';
import { OrgMemberEntity } from './organizations/entities/org-member.entity';
import { MembershipPlanEntity } from './system-admin/entities/membership-plan.entity';
import { UsageEventEntity } from './usage/entities/usage-event.entity';
import { TenantUsageEntity } from './usage/entities/tenant-usage.entity';
import { UsageModule } from './usage/usage.module';
import { TemplatesModule } from './templates/templates.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    TypeOrmModule.forRoot({
      type: 'mysql',
      host: process.env.DB_HOST ?? 'localhost',
      port: parseInt(process.env.DB_PORT ?? '3306'),
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      entities: [
        DocumentEntity,
        DocumentFolderEntity,
        FileEntity,
        HitlReviewEntity,
        ChatSessionEntity,
        ChatMessageEntity,
        ChatRatingEntity,
        OrganizationEntity,
        OrgMemberEntity,
        MembershipPlanEntity,
        UsageEventEntity,
        TenantUsageEntity,
      ],
      synchronize: true, // auto-creates tables — fine for MVP, disable in production
      extra: {
        connectionLimit: 20,
        waitForConnections: true,
        queueLimit: 0,
      },
    }),
    AuthModule,
    AppConfigModule,
    SharedModule,
    FileModule,
    VectorstoreModule,
    IngestionModule,
    AgentModule,
    DocumentsModule,
    ChatModule,
    HitlModule,
    QueryModule,
    TranscriptionModule,
    OrganizationsModule,
    SystemAdminModule,
    UsageModule,
    TemplatesModule,
  ],
  controllers: [HealthzController],
  providers: [
    {
      provide: APP_GUARD,
      useClass: OrgRequiredGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(AuthMiddleware)
      .exclude('/health', '/status', '/_next/(.*)', '/static/(.*)')
      .forRoutes('*');
  }
}
