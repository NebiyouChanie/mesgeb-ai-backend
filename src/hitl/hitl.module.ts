import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HitlReviewEntity } from './entities/hitl-review.entity';
import { HitlService } from './hitl.service';
import { HitlController } from './hitl.controller';
import { IngestionModule } from '../ingestion/ingestion.module';
import { DocumentsModule } from '../documents/documents.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([HitlReviewEntity]),
    forwardRef(() => IngestionModule),
    forwardRef(() => DocumentsModule),
  ],
  providers: [HitlService],
  controllers: [HitlController],
  exports: [HitlService],
})
export class HitlModule {}
