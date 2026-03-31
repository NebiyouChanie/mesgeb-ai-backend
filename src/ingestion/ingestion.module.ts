import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { IngestionController } from './ingestion.controller';
import { IngestionService } from './ingestion.service';
import { CleanerService } from './cleaner.service';
import { ChunkerService } from './chunker.service';
import { EmbedderService } from './embedder.service';
import { ExtractorFactory } from './extractor/extractor.factory';
import { PdfExtractor } from './extractor/pdf.extractor';
import { TextExtractor } from './extractor/text.extractor';
import { SharedModule } from '../shared/shared.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { DocumentsModule } from '../documents/documents.module';

@Module({
  imports: [SharedModule, VectorstoreModule, MulterModule, DocumentsModule],
  controllers: [IngestionController],
  providers: [
    IngestionService,
    CleanerService,
    ChunkerService,
    EmbedderService,
    ExtractorFactory,
    PdfExtractor,
    TextExtractor,
  ],
  exports: [IngestionService],
})
export class IngestionModule {}
