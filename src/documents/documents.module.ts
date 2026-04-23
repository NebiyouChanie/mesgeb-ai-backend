import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DocumentsController } from './documents.controller';
import { DocumentEntity } from './entities/document.entity';
import { DocumentFolderEntity } from './entities/document-folder.entity';
import { DocumentService } from './document.service';
import { FileModule } from '../files/file.module';
import { IngestionModule } from '../ingestion/ingestion.module';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';
import { SharedModule } from '../shared/shared.module';
import { FoldersController } from './folders.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([DocumentEntity, DocumentFolderEntity]),
    VectorstoreModule,
    SharedModule,
    FileModule,
    forwardRef(() => IngestionModule),
  ],
  controllers: [DocumentsController, FoldersController],
  providers: [DocumentService],
  exports: [DocumentService],
})
export class DocumentsModule {}
