import { Module, forwardRef } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { IngestionController } from './ingestion.controller';
import { IngestionService } from './ingestion.service';
import { IngestionWorkerService } from './ingestion-worker.service';
import { CleanerService } from './cleaner.service';
import { ChunkerService } from './chunker.service';
import { EmbedderService } from './embedder.service';
import { ExtractorFactory } from './extractor/extractor.factory';
import { PdfExtractor } from './extractor/pdf.extractor';
import { TextExtractor } from './extractor/text.extractor';
import { VlmExtractor } from './extractor/vlm.extractor';
import { SharedModule } from '../shared/shared.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { DocumentsModule } from '../documents/documents.module';
import { FileModule } from '../files/file.module';

@Module({
  imports: [
    SharedModule,
    VectorstoreModule,
    MulterModule,
    FileModule,
    forwardRef(() => DocumentsModule),
  ],
  controllers: [IngestionController],
  providers: [
    IngestionService,
    IngestionWorkerService,
    CleanerService,
    ChunkerService,
    EmbedderService,
    ExtractorFactory,
    PdfExtractor,
    TextExtractor,
    VlmExtractor,
  ],
  exports: [IngestionService],
})
export class IngestionModule {}
