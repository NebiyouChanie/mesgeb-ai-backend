import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { DocumentAccessService } from './document-access.service';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';

@Module({
  imports: [VectorstoreModule],
  controllers: [DocumentsController],
  providers: [DocumentAccessService],
  exports: [DocumentAccessService],
})
export class DocumentsModule {}
