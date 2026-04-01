import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfigModule } from './config/config.module';
import { SharedModule } from './shared/shared.module';
import { VectorstoreModule } from './vectorstore/vectorstore.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { AgentModule } from './agent/agent.module';
import { DocumentsModule } from './documents/documents.module';
import { ChatModule } from './chat/chat.module';
import { AuthModule } from './auth/auth.module';
import { AuthMiddleware } from './auth/auth.middleware';
import { DocumentAccessEntity } from './documents/entities/document-access.entity';
import { DocumentMetaEntity } from './documents/entities/document-meta.entity';
import { ChatSessionEntity } from './chat/entities/chat-session.entity';
import { ChatMessageEntity } from './chat/entities/chat-message.entity';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRoot({
      type: 'mysql',
      host: process.env.DB_HOST ?? 'localhost',
      port: parseInt(process.env.DB_PORT ?? '3306'),
      username: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      entities: [DocumentAccessEntity, DocumentMetaEntity, ChatSessionEntity, ChatMessageEntity],
      synchronize: true, // auto-creates tables — fine for MVP, disable in production
    }),
    AuthModule,
    AppConfigModule,
    SharedModule,
    VectorstoreModule,
    IngestionModule,
    AgentModule,
    DocumentsModule,
    ChatModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(AuthMiddleware)
      .exclude('/health', '/status')
      .forRoutes('*');
  }
}
