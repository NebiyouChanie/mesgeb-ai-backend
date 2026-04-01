import { Controller, Delete, Get, Param, Patch, Body, Logger } from '@nestjs/common';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { DocumentAccessService } from './document-access.service';

@Controller('documents')
export class DocumentsController {
  private readonly logger = new Logger(DocumentsController.name);

  constructor(
    private readonly weaviate: WeaviateService,
    private readonly documentAccess: DocumentAccessService,
  ) {}

  @Get()
  async list() {
    const docs = await this.weaviate.listDocuments();
    return Promise.all(
      docs.map(async (doc) => {
        const access = await this.documentAccess.getDocumentAccess(doc.docId);
        return { ...doc, ...access };
      }),
    );
  }

  @Delete(':docId')
  async delete(@Param('docId') docId: string) {
    await this.weaviate.deleteByDocId(docId);
    await this.documentAccess.deleteDocumentMeta(docId);
    return { message: `Document ${docId} deleted` };
  }

  @Patch(':docId/access')
  async updateAccess(
    @Param('docId') docId: string,
    @Body() body: { isPublic: boolean; roles: string[] },
  ) {
    await this.documentAccess.updateAccess(docId, body.isPublic, body.roles ?? []);
    return { message: 'Access updated' };
  }
}
