import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DocumentsController } from './documents.controller';
import { DocumentAccessService } from './document-access.service';
import { DocumentAccessEntity } from './entities/document-access.entity';
import { DocumentMetaEntity } from './entities/document-meta.entity';
import { VectorstoreModule } from '../vectorstore/vectorstore.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([DocumentAccessEntity, DocumentMetaEntity]),
    VectorstoreModule,
  ],
  controllers: [DocumentsController],
  providers: [DocumentAccessService],
  exports: [DocumentAccessService],
})
export class DocumentsModule {}
