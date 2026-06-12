import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { v4 as uuidv4 } from 'uuid';
import { DataSource, FindOperator, IsNull, Repository } from 'typeorm';
import type { AuthInfo } from '../auth/auth.types';

/** TypeORM WHERE helper: converts null to IsNull() for nullable columns. */
function orgWhere(orgId: string | null): string | FindOperator<any> {
  return orgId ?? IsNull();
}
import { DocumentEntity } from './entities/document.entity';
import { DocumentFolderEntity } from './entities/document-folder.entity';
import { FileService } from '../files/file.service';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { EmbeddingService } from '../shared/llm/embedding.service';

export interface UpdateDocumentPatch {
  docName?: string;
  isPublic?: boolean;
  allowedRoles?: string[];
  tags?: string[];
  description?: string;
  documentDate?: string;   // ISO date string "YYYY-MM-DD"
  documentType?: string;
  detectedLanguage?: string;
}

@Injectable()
export class DocumentService {
  private readonly logger = new Logger(DocumentService.name);

  constructor(
    @InjectRepository(DocumentEntity)
    private readonly docRepo: Repository<DocumentEntity>,
    @InjectRepository(DocumentFolderEntity)
    private readonly folderRepo: Repository<DocumentFolderEntity>,
    private readonly fileService: FileService,
    private readonly weaviate: WeaviateService,
    private readonly embedding: EmbeddingService,
    private readonly dataSource: DataSource,
  ) {}

  async upload(
    tmpPath: string,
    originalFileName: string,
    mimeType: string,
    auth: AuthInfo,
    folderId: string | null,
    isPublic: boolean,
    allowedRoles: string[],
    ingestionMethod: 'auto' | 'vlm' = 'auto',
  ): Promise<DocumentEntity> {
    if (folderId) {
      const folder = await this.folderRepo.findOne({
        where: { id: folderId, userId: auth.userId, orgId: orgWhere(auth.orgId) },
      });
      if (!folder) throw new NotFoundException('Folder not found');
    }

    const file = await this.fileService.store(tmpPath, originalFileName, mimeType, auth.userId, auth.orgId);

    const docId = uuidv4();
    const doc = this.docRepo.create({
      id: docId,
      userId: auth.userId,
      orgId: auth.orgId,
      folderId,
      fileId: file.id,
      weaviateDocId: docId,
      docName: originalFileName,
      isPublic,
      allowedRoles,
      ingestionStatus: 'pending',
      ingestionMethod,
    });

    // Return immediately — worker picks this up within 5 seconds
    return this.docRepo.save(doc);
  }

  /**
   * Create a document record for a chat-attached file that has already been
   * stored via FileService and ingested via IngestionService.
   */
  async createChatAttachment(
    docId: string,
    fileId: string,
    originalFileName: string,
    auth: AuthInfo,
    chunkCount: number,
    chunkingStrategy?: string,
    embeddingTokensUsed?: number,
  ): Promise<DocumentEntity> {
    const doc = this.docRepo.create({
      id: docId,
      userId: auth.userId,
      orgId: auth.orgId,
      folderId: null,
      fileId,
      weaviateDocId: docId,
      docName: originalFileName,
      isPublic: false,
      allowedRoles: [],
      ingestionStatus: 'ingested',
      ingestionMethod: 'auto',
      source: 'chat-attachment',
      chunkCount,
      ...(chunkingStrategy != null && { chunkingStrategy }),
      ...(embeddingTokensUsed != null && { embeddingTokensUsed }),
    });
    return this.docRepo.save(doc);
  }

  // ── Worker-facing methods ─────────────────────────────────────────────────

  /**
   * Atomically claim one pending document. Uses FOR UPDATE SKIP LOCKED so
   * multiple workers can never claim the same document.
   */
  async claimNextPending(): Promise<DocumentEntity | null> {
    return this.dataSource.transaction(async (em) => {
      const doc = await em
        .getRepository(DocumentEntity)
        .createQueryBuilder('doc')
        .where('doc.ingestionStatus = :status', { status: 'pending' })
        .orderBy('doc.createdAt', 'ASC')
        .setLock('pessimistic_write_or_fail')
        .getOne()
        .catch(() => null); // SKIP LOCKED: returns null if all rows are locked

      if (!doc) return null;

      doc.ingestionStatus = 'processing';
      doc.ingestionProgress = 0;
      doc.ingestionMessage = 'Starting...';
      await em.save(doc);
      return doc;
    });
  }

  async updateIngestionProgress(docId: string, progress: number, message: string): Promise<void> {
    await this.docRepo.update(docId, { ingestionProgress: progress, ingestionMessage: message });
  }

  async markIngested(
    docId: string,
    chunkCount: number,
    chunkingStrategy?: string,
    recordCount?: number | null,
    embeddingTokensUsed?: number,
  ): Promise<void> {
    await this.docRepo.update(docId, {
      ingestionStatus: 'ingested',
      ingestionProgress: 100,
      ingestionMessage: null,
      ingestionError: null,
      chunkCount,
      ...(chunkingStrategy != null && { chunkingStrategy }),
      ...(recordCount !== undefined && { recordCount }),
      ...(embeddingTokensUsed != null && { embeddingTokensUsed }),
    });
    await this.syncDocumentWeaviateMetadata(docId);
  }

  async markIngestionFailed(docId: string, error: string): Promise<void> {
    await this.docRepo.update(docId, {
      ingestionStatus: 'failed',
      ingestionProgress: null,
      ingestionMessage: null,
      ingestionError: error,
    });
  }

  async markPendingReview(docId: string): Promise<void> {
    await this.docRepo.update(docId, {
      ingestionStatus: 'pending_review',
      ingestionProgress: 15,
      ingestionMessage: 'Awaiting human review of handwritten fields',
      ingestionError: null,
    });
  }

  // ── Standard CRUD ─────────────────────────────────────────────────────────

  async listFolder(
    userId: string,
    orgId: string | null,
    folderId?: string,
    tags?: string[],
  ): Promise<{ folders: DocumentFolderEntity[]; documents: DocumentEntity[] }> {
    const org = orgWhere(orgId);
    const folderWhere = folderId ? { userId, orgId: org, parentId: folderId } : { userId, orgId: org, parentId: IsNull() };
    const docWhere = folderId ? { userId, orgId: org, folderId } : { userId, orgId: org, folderId: IsNull() };

    const [folders, allDocs] = await Promise.all([
      this.folderRepo.find({ where: folderWhere }),
      this.docRepo.find({ where: docWhere, order: { createdAt: 'DESC' } }),
    ]);

    const documents =
      tags && tags.length > 0
        ? allDocs.filter((d) => tags.every((t) => d.tags?.includes(t)))
        : allDocs;

    return { folders, documents };
  }

  /**
   * Returns all unique tags used across a user's documents (for autocomplete).
   */
  async listAllTags(userId: string, orgId: string | null): Promise<string[]> {
    const docs = await this.docRepo.find({
      where: { userId, orgId: orgWhere(orgId) },
      select: ['tags'],
    });
    const tagSet = new Set<string>();
    for (const doc of docs) {
      for (const tag of doc.tags ?? []) {
        tagSet.add(tag);
      }
    }
    return Array.from(tagSet).sort();
  }

  async getById(docId: string, userId: string, orgId?: string | null): Promise<DocumentEntity> {
    const where: Record<string, any> = { id: docId, userId };
    if (orgId !== undefined) where.orgId = orgWhere(orgId);
    const doc = await this.docRepo.findOne({ where });
    if (!doc) throw new NotFoundException('Document not found');
    return doc;
  }

  /**
   * Like getById but also allows access for public documents and role-shared
   * documents. Used by the download/view endpoint so citation panel links work
   * for documents the user can search but does not own.
   */
  async getByIdAccessible(docId: string, userId: string, role: string, orgId: string | null): Promise<DocumentEntity> {
    // Try by primary id first, then by weaviateDocId (for documents ingested
    // via the legacy path where the Weaviate docId differs from the DB id).
    const org = orgWhere(orgId);
    const doc =
      (await this.docRepo.findOne({ where: { id: docId, orgId: org } })) ??
      (await this.docRepo.findOne({ where: { weaviateDocId: docId, orgId: org } }));
    if (!doc) throw new NotFoundException('Document not found');

    const isOwner = doc.userId === userId;
    const isPublic = doc.isPublic;
    const hasRole = Array.isArray(doc.allowedRoles) && (
      doc.allowedRoles.includes(role) || doc.allowedRoles.includes('admin')
    );

    if (!isOwner && !isPublic && !hasRole) {
      throw new NotFoundException('Document not found');
    }
    return doc;
  }

  async createFolder(
    userId: string,
    orgId: string | null,
    folderName: string,
    parentId?: string,
  ): Promise<DocumentFolderEntity> {
    if (parentId) {
      const parent = await this.folderRepo.findOne({ where: { id: parentId, userId, orgId: orgWhere(orgId) } });
      if (!parent) throw new NotFoundException('Parent folder not found');
    }
    return this.folderRepo.save(
      this.folderRepo.create({ userId, orgId, folderName, parentId: parentId ?? null }),
    );
  }

  async getFolderById(folderId: string, userId: string, orgId?: string | null): Promise<DocumentFolderEntity> {
    const where: Record<string, any> = { id: folderId, userId };
    if (orgId !== undefined) where.orgId = orgWhere(orgId);
    const folder = await this.folderRepo.findOne({ where });
    if (!folder) throw new NotFoundException('Folder not found');
    return folder;
  }

  async updateFolder(
    folderId: string,
    userId: string,
    orgId: string | null,
    patch: { folderName?: string },
  ): Promise<DocumentFolderEntity> {
    const folder = await this.getFolderById(folderId, userId, orgId);
    if (typeof patch.folderName === 'string' && patch.folderName.trim()) {
      folder.folderName = patch.folderName.trim();
    }
    return this.folderRepo.save(folder);
  }

  async deleteFolder(folderId: string, userId: string, orgId: string | null): Promise<void> {
    await this.getFolderById(folderId, userId, orgId);
    await this.deleteFolderRecursive(folderId, userId, orgId);
  }

  private async deleteFolderRecursive(folderId: string, userId: string, orgId: string | null): Promise<void> {
    const org = orgWhere(orgId);
    const [documents, subfolders] = await Promise.all([
      this.docRepo.find({ where: { userId, orgId: org, folderId } }),
      this.folderRepo.find({ where: { userId, orgId: org, parentId: folderId } }),
    ]);

    for (const doc of documents) {
      if (doc.weaviateDocId) {
        await this.weaviate.deleteByDocId(orgId, doc.weaviateDocId).catch(() => {});
      }
      await this.docRepo.delete({ id: doc.id, userId, orgId: org });
      await this.fileService.deleteById(doc.fileId).catch(() => {});
    }

    for (const subfolder of subfolders) {
      await this.deleteFolderRecursive(subfolder.id, userId, orgId);
    }

    await this.folderRepo.delete({ id: folderId, userId, orgId: org });
  }

  async moveDocument(docId: string, userId: string, orgId: string | null, targetFolderId: string | null): Promise<void> {
    const org = orgWhere(orgId);
    if (targetFolderId) {
      const folder = await this.folderRepo.findOne({ where: { id: targetFolderId, userId, orgId: org } });
      if (!folder) throw new NotFoundException('Target folder not found');
    }
    await this.docRepo.update({ id: docId, userId, orgId: org }, { folderId: targetFolderId });
  }

  async updateDocument(
    docId: string,
    userId: string,
    orgId: string | null,
    patch: UpdateDocumentPatch,
  ): Promise<DocumentEntity> {
    const doc = await this.getById(docId, userId, orgId);
    if (typeof patch.docName === 'string' && patch.docName.trim()) {
      doc.docName = patch.docName.trim();
    }
    if (typeof patch.isPublic === 'boolean') {
      doc.isPublic = patch.isPublic;
    }
    if (Array.isArray(patch.allowedRoles)) {
      doc.allowedRoles = patch.allowedRoles;
    }
    if (Array.isArray(patch.tags)) {
      doc.tags = patch.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    }
    if (typeof patch.description === 'string') {
      doc.description = patch.description || null;
    }
    if (typeof patch.documentDate === 'string') {
      doc.documentDate = patch.documentDate ? new Date(patch.documentDate) : null;
    }
    if (typeof patch.documentType === 'string') {
      doc.documentType = patch.documentType || null;
    }
    if (typeof patch.detectedLanguage === 'string') {
      doc.detectedLanguage = patch.detectedLanguage || null;
    }
    const saved = await this.docRepo.save(doc);
    if (saved.ingestionStatus === 'ingested') {
      await this.syncDocumentWeaviateMetadata(docId);
    }
    return saved;
  }

  /**
   * Persists the full auto-analysis result produced during ingestion.
   * suggestedTags — user can promote to `tags` via PATCH /documents/:docId.
   * description and documentType are written directly if not already set by the user.
   */
  async saveAutoAnalysis(
    docId: string,
    result: {
      suggestedTags: string[];
      description: string | null;
      documentType: string | null;
      detectedLanguage: string | null;
    },
  ): Promise<void> {
    const doc = await this.docRepo.findOne({ where: { id: docId } });
    if (!doc) return;
    const patch: Partial<DocumentEntity> = { suggestedTags: result.suggestedTags };
    if (!doc.description && result.description) patch.description = result.description;
    if (!doc.documentType && result.documentType) patch.documentType = result.documentType;
    if (!doc.detectedLanguage && result.detectedLanguage) patch.detectedLanguage = result.detectedLanguage;
    await this.docRepo.update(docId, patch);
    if (doc.ingestionStatus === 'ingested') {
      await this.syncDocumentWeaviateMetadata(docId);
    }
  }

  /**
   * Refreshes the `Doc_documents` Weaviate row from MySQL (after ingest or metadata changes).
   * Templates are synced regardless of ingestion status so find_document can discover them.
   */
  async syncDocumentWeaviateMetadata(docId: string): Promise<void> {
    const doc = await this.docRepo.findOne({ where: { id: docId } });
    if (!doc) return;
    // Allow templates to be synced even if not fully ingested, so find_document discovers them.
    if (doc.ingestionStatus !== 'ingested' && doc.documentType !== 'template') return;

    const textToEmbed = [doc.docName, doc.description ?? '', (doc.tags ?? []).join(' '), doc.documentType ?? '']
      .join(' ')
      .trim();

    try {
      const vector = await this.embedding.embedText(textToEmbed || doc.docName);
      await this.weaviate.upsertDocumentMetadata(
        doc.orgId,
        doc.id,
        doc.docName,
        doc.description,
        doc.tags ?? [],
        doc.documentType,
        doc.detectedLanguage,
        doc.userId,
        doc.isPublic,
        doc.allowedRoles ?? [],
        vector,
      );
    } catch (err) {
      this.logger.warn(
        `Weaviate document metadata sync failed for ${docId}: ${(err as Error).message}`,
      );
    }
  }

  async deleteDocument(docId: string, userId: string, orgId: string | null): Promise<void> {
    const doc = await this.getById(docId, userId, orgId);
    if (doc.weaviateDocId) {
      await this.weaviate.deleteByDocId(orgId, doc.weaviateDocId);
    }
    await this.docRepo.delete({ id: doc.id, userId, orgId: orgWhere(orgId) });
    await this.fileService.deleteById(doc.fileId);
  }

  /**
   * Returns weaviateDocIds of all ingested documents accessible to the given role.
   * Used by the RAG agent to filter Weaviate chunk searches.
   */
  async getAccessibleFileIds(role: string, orgId: string | null): Promise<string[]> {
    // Include both ingested documents and templates (templates may not be fully
    // ingested but are synced to Weaviate for find_document discovery).
    const docs = await this.docRepo.find({
      where: [
        { ingestionStatus: 'ingested', orgId: orgWhere(orgId) },
        { documentType: 'template', orgId: orgWhere(orgId) },
      ],
      select: ['weaviateDocId', 'isPublic', 'allowedRoles'],
    });

    return docs
      .filter(
        (d) =>
          d.isPublic ||
          d.allowedRoles?.includes(role) ||
          d.allowedRoles?.includes('admin'),
      )
      .map((d) => d.weaviateDocId)
      .filter(Boolean);
  }
}
