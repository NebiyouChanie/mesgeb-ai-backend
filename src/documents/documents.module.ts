import { Module } from '@nestjs/common';
import { DocumentsController } from './documents.controller';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';

@Module({
  imports: [VectorstoreModule],
  controllers: [DocumentsController],
})
export class DocumentsModule {}
