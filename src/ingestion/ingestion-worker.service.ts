import { Inject, Injectable, Logger, OnModuleInit, forwardRef } from '@nestjs/common';
import { DocumentService } from '../documents/document.service';
import { FileService } from '../files/file.service';
import { IngestionService } from './ingestion.service';

@Injectable()
export class IngestionWorkerService implements OnModuleInit {
  private readonly logger = new Logger(IngestionWorkerService.name);

  constructor(
    @Inject(forwardRef(() => DocumentService))
    private readonly docService: DocumentService,
    private readonly fileService: FileService,
    private readonly ingestionService: IngestionService,
  ) {}

  onModuleInit(): void {
    setInterval(() => this.processNextPendingDocument(), 5_000);
  }

  private async processNextPendingDocument(): Promise<void> {
    const doc = await this.docService.claimNextPending();
    if (!doc) return;

    this.logger.log(`Ingesting document ${doc.id}: ${doc.docName}`);

    try {
      const file = await this.fileService.getById(doc.fileId);
      if (!file) throw new Error(`File record not found for document ${doc.id}`);

      const filePath = this.fileService.getStoragePath(file.id);

      const result = await this.ingestionService.ingestStoredDocument(
        doc.id,
        filePath,
        doc.docName,
        (progress, message) =>
          this.docService.updateIngestionProgress(doc.id, progress, message),
      );

      await this.docService.markIngested(doc.id, result.chunkCount);
      this.logger.log(`Document ${doc.id} ingested: ${result.chunkCount} chunks`);
    } catch (error) {
      this.logger.error(`Document ${doc.id} ingestion failed: ${(error as Error).message}`);
      await this.docService.markIngestionFailed(doc.id, (error as Error).message);
    }
  }
}
