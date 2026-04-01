import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DocumentAccessEntity } from './entities/document-access.entity';
import { DocumentMetaEntity } from './entities/document-meta.entity';

@Injectable()
export class DocumentAccessService {
  constructor(
    @InjectRepository(DocumentAccessEntity)
    private access: Repository<DocumentAccessEntity>,
    @InjectRepository(DocumentMetaEntity)
    private meta: Repository<DocumentMetaEntity>,
  ) {}

  // Called at ingest — upsert meta row and replace access rows
  async setAccess(
    fileId: string,
    filename: string,
    uploadedBy: string,
    roles: string[],
    isPublic: boolean,
  ): Promise<void> {
    // Upsert document_meta row (create on first ingest, update on re-ingest)
    await this.meta.upsert(
      { fileId, filename, uploadedBy, isPublic },
      { conflictPaths: ['fileId'], skipUpdateIfNoValuesChanged: true },
    );

    // Replace access rows for this file
    await this.access.delete({ fileId });
    if (!isPublic && roles.length > 0) {
      await this.access.save(
        roles.map((role) => this.access.create({ fileId, role })),
      );
    }
  }

  // Called before every chat query — returns which fileIds this role can search
  async getAccessibleFileIds(role: string): Promise<string[]> {
    // Public files — accessible to everyone
    const publicDocs = await this.meta.find({ where: { isPublic: true } });
    const publicFileIds = publicDocs.map((d) => d.fileId);

    // Files explicitly granted to this role or admin
    const rows = await this.access.find({
      where: [{ role }, { role: 'admin' }],
    });
    const privateFileIds = rows.map((r) => r.fileId);

    return [...new Set([...publicFileIds, ...privateFileIds])];
  }

  async grantAccess(fileId: string, role: string): Promise<void> {
    await this.access.save(this.access.create({ fileId, role }));
  }

  async revokeAccess(fileId: string, role: string): Promise<void> {
    await this.access.delete({ fileId, role });
  }

  async getDocumentAccess(fileId: string): Promise<{ isPublic: boolean; roles: string[]; uploadedBy: string }> {
    const meta = await this.meta.findOneBy({ fileId });
    const rows = await this.access.find({ where: { fileId } });
    return {
      isPublic: meta?.isPublic ?? false,
      roles: rows.map((r) => r.role),
      uploadedBy: meta?.uploadedBy ?? '',
    };
  }

  async updateAccess(fileId: string, isPublic: boolean, roles: string[]): Promise<void> {
    await this.meta.update({ fileId }, { isPublic });
    await this.access.delete({ fileId });
    if (!isPublic && roles.length > 0) {
      await this.access.save(roles.map((role) => this.access.create({ fileId, role })));
    }
  }

  async deleteDocumentMeta(fileId: string): Promise<void> {
    await this.access.delete({ fileId });
    await this.meta.delete({ fileId });
  }
}
