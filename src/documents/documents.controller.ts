import { Controller, Delete, Get, Param, Logger } from '@nestjs/common';
import { WeaviateService } from '../vectorstore/weaviate.service';

@Controller('documents')
export class DocumentsController {
  private readonly logger = new Logger(DocumentsController.name);

  constructor(private readonly weaviate: WeaviateService) {}

  @Get()
  async list() {
    return this.weaviate.listDocuments();
  }

  @Delete(':docId')
  async delete(@Param('docId') docId: string) {
    await this.weaviate.deleteByDocId(docId);
    return { message: `Document ${docId} and all its chunks have been deleted` };
  }
}
