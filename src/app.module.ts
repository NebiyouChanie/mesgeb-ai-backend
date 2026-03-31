import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppConfigModule } from './config/config.module';
import { SharedModule } from './shared/shared.module';
import { VectorstoreModule } from './vectorstore/vectorstore.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { AgentModule } from './agent/agent.module';
import { DocumentsModule } from './documents/documents.module';
import { AuthModule } from './auth/auth.module';
import { AuthMiddleware } from './auth/auth.middleware';

@Module({
  imports: [
    AuthModule,
    ConfigModule.forRoot({ isGlobal: true }), // loads .env into process.env
    AppConfigModule,
    SharedModule,
    VectorstoreModule,
    IngestionModule,
    AgentModule,
    DocumentsModule,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(AuthMiddleware)
      .exclude('/health', '/status')
      .forRoutes('*');  // ← protects every route automatically
  }
}
