import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { DocumentEntity } from '../documents/entities/document.entity';
import { DocumentService } from '../documents/document.service';
import { FileService } from '../files/file.service';
import { TemplateExtractorService } from './template-extractor.service';
import { TemplateVariableDetectorService } from './template-variable-detector.service';
import type { ExtractedTemplate } from './types/template.types';

@Injectable()
export class TemplatesService {
  private readonly logger = new Logger(TemplatesService.name);

  constructor(
    @InjectRepository(DocumentEntity)
    private readonly documentRepo: Repository<DocumentEntity>,
    private readonly documentService: DocumentService,
    private readonly fileService: FileService,
    private readonly extractor: TemplateExtractorService,
    private readonly variableDetector: TemplateVariableDetectorService,
  ) {}

  /**
   * Extract template structure from an existing document.
   *
   * Pipeline:
   * 1. Load the document and its file from storage
   * 2. Convert first page to image → VLM structure extraction (pass 1)
   * 3. Run variable detection on the extracted blocks (pass 2)
   * 4. Save the result as extractedTemplate on the document entity
   * 5. Set documentType to 'template' if not already
   */
  async extractTemplate(docId: string, orgId: string | null): Promise<ExtractedTemplate> {
    const doc = await this.documentRepo.findOneBy({ id: docId, orgId: orgId ?? undefined as never });
    if (!doc) throw new NotFoundException('Document not found');

    const filePath = this.fileService.getStoragePath(doc.fileId);
    const file = await this.fileService.getById(doc.fileId);
    if (!file) throw new NotFoundException('File not found for document');
    const mimeType = file.fileMimeType;

    this.logger.log(`Extracting template from document "${doc.docName}" (${docId})`);

    // Pass 1: VLM structure extraction
    const rawTemplate = await this.extractor.extract(filePath, mimeType);

    // Pass 2: Variable detection
    const template = await this.variableDetector.detect(rawTemplate);

    // Persist on the document entity
    await this.documentRepo.update(
      { id: docId },
      {
        extractedTemplate: template as unknown as object,
        documentType: 'template',
      },
    );

    // Sync to Weaviate so find_document can discover this template,
    // even if the normal ingestion pipeline hasn't finished yet.
    await this.documentService.syncDocumentWeaviateMetadata(docId);

    this.logger.log(
      `Template extracted and saved for "${doc.docName}": ` +
      `${template.structure.length} elements, ` +
      `${this.countVariables(template)} variables`,
    );

    return template;
  }

  /**
   * Get the extracted template for a document.
   */
  async getTemplate(docId: string): Promise<ExtractedTemplate | null> {
    const doc = await this.documentRepo.findOne({
      select: ['extractedTemplate'],
      where: { id: docId },
    });
    return (doc?.extractedTemplate as ExtractedTemplate) ?? null;
  }

  private countVariables(template: ExtractedTemplate): number {
    let count = 0;
    for (const el of template.structure) {
      if (el.type === 'row') {
        for (const col of el.columns) {
          count += col.blocks.filter((b) => b.isVariable).length;
        }
      } else if (el.isVariable) {
        count++;
      }
    }
    return count;
  }
}
