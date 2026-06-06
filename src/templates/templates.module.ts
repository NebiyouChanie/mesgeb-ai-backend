import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SharedModule } from '../shared/shared.module';
import { FileModule } from '../files/file.module';
import { DocumentsModule } from '../documents/documents.module';
import { DocumentEntity } from '../documents/entities/document.entity';
import { TemplatesController } from './templates.controller';
import { TemplatesService } from './templates.service';
import { TemplateExtractorService } from './template-extractor.service';
import { TemplateVariableDetectorService } from './template-variable-detector.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([DocumentEntity]),
    SharedModule,
    FileModule,
    forwardRef(() => DocumentsModule),
  ],
  controllers: [TemplatesController],
  providers: [
    TemplatesService,
    TemplateExtractorService,
    TemplateVariableDetectorService,
  ],
  exports: [TemplatesService],
})
export class TemplatesModule {}
