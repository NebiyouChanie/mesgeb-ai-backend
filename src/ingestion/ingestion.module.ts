import { Module, forwardRef } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { IngestionController } from './ingestion.controller';
import { IngestionService } from './ingestion.service';
import { IngestionWorkerService } from './ingestion-worker.service';
import { CleanerService } from './cleaner.service';
import { FidelCorrectionService } from './fidel-correction.service';
import { ChunkerService } from './chunker.service';
import { EmbedderService } from './embedder.service';
import { ExtractorFactory } from './extractor/extractor.factory';
import { PdfExtractor } from './extractor/pdf.extractor';
import { TextExtractor } from './extractor/text.extractor';
import { VlmExtractor } from './extractor/vlm.extractor';
import { ImagePreprocessorService } from './extractor/scan/image-preprocessor.service';
import { SharedModule } from '../shared/shared.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { DocumentsModule } from '../documents/documents.module';
import { FileModule } from '../files/file.module';
import { HitlModule } from '../hitl/hitl.module';

@Module({
  imports: [
    SharedModule,
    VectorstoreModule,
    MulterModule,
    FileModule,
    forwardRef(() => DocumentsModule),
    forwardRef(() => HitlModule),
  ],
  controllers: [IngestionController],
  providers: [
    IngestionService,
    IngestionWorkerService,
    CleanerService,
    FidelCorrectionService,
    ChunkerService,
    EmbedderService,
    ExtractorFactory,
    PdfExtractor,
    TextExtractor,
    VlmExtractor,
    ImagePreprocessorService,
  ],
  exports: [IngestionService, IngestionWorkerService],
})
export class IngestionModule {}
