import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppConfigModule } from './config/config.module';
import { SharedModule } from './shared/shared.module';
import { VectorstoreModule } from './vectorstore/vectorstore.module';
import { IngestionModule } from './ingestion/ingestion.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }), // loads .env into process.env
    AppConfigModule,
    SharedModule,
    VectorstoreModule,
    IngestionModule,
  ],
})
export class AppModule {}
