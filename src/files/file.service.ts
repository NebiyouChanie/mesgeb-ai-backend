import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import { mkdir, rename, unlink } from 'fs/promises';
import { dirname, join } from 'path';
import { DataSource, Repository } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { AppConfigService } from '../config/config.service';
import { FileEntity } from './entities/file.entity';

@Injectable()
export class FileService {
  constructor(
    @InjectRepository(FileEntity)
    private readonly fileRepo: Repository<FileEntity>,
    private readonly config: AppConfigService,
    private readonly dataSource: DataSource,
  ) {}

  async store(
    tmpPath: string,
    originalFileName: string,
    mimeType: string,
    uploadedBy: string,
    orgId: string | null = null,
  ): Promise<FileEntity> {
    const fileId = uuidv4();
    const { hash, size } = await this.hashAndSize(tmpPath);

    const entity = this.fileRepo.create({
      id: fileId,
      uploadedBy,
      orgId,
      originalFileName,
      fileMimeType: mimeType,
      fileSize: size,
      fileHash: `sha256:${hash}`,
    });

    // Wrap DB save and file move in a transaction so a failed move rolls back the record
    return this.dataSource.transaction(async (em) => {
      await em.save(FileEntity, entity);
      await this.moveToStorage(fileId, tmpPath);
      return entity;
    });
  }

  async getById(fileId: string): Promise<FileEntity | null> {
    return this.fileRepo.findOne({ where: { id: fileId } });
  }

  async deleteById(fileId: string): Promise<void> {
    const targetPath = this.getStoragePath(fileId);
    await this.fileRepo.delete({ id: fileId });
    await unlink(targetPath).catch(() => undefined); // best-effort — DB record is gone regardless
  }

  getStoragePath(fileId: string): string {
    return join(
      this.config.filesStorageDir,
      fileId.substring(0, 2),
      fileId.substring(2, 4),
      fileId,
    );
  }

  private async moveToStorage(fileId: string, tmpPath: string): Promise<void> {
    const targetPath = this.getStoragePath(fileId);
    await mkdir(dirname(targetPath), { recursive: true });
    await rename(tmpPath, targetPath);
  }

  private async hashAndSize(filePath: string): Promise<{ hash: string; size: number }> {
    return new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = createReadStream(filePath);
      let size = 0;

      stream.on('data', (chunk) => {
        hash.update(chunk);
        size += chunk.length;
      });
      stream.on('end', () => resolve({ hash: hash.digest('hex'), size }));
      stream.on('error', reject);
    });
  }
}
