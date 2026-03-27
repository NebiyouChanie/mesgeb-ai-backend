import {
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import * as path from 'path';
import * as fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { IngestionService } from './ingestion.service';
import { IngestResponseDto } from './dto/ingest-response.dto';

@Controller('ingest')
export class IngestionController {
  private readonly logger = new Logger(IngestionController.name);

  constructor(private readonly ingestionService: IngestionService) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (req, file, cb) => {
          const uploadDir = process.env.UPLOAD_DIR ?? '/tmp/knowledge-mvp-uploads';
          fs.mkdirSync(uploadDir, { recursive: true });
          cb(null, uploadDir);
        },
        filename: (req, file, cb) => {
          const ext = path.extname(file.originalname);
          cb(null, `${uuidv4()}${ext}`);
        },
      }),
      limits: {
        fileSize: 50 * 1024 * 1024, // 50MB max
      },
      fileFilter: (req, file, cb) => {
        const allowed = [
          'application/pdf',
          'text/plain',
          'text/markdown',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'image/png',
          'image/jpeg',
        ];
        if (allowed.includes(file.mimetype)) {
          cb(null, true);
        } else {
          cb(new BadRequestException(`File type not supported: ${file.mimetype}`), false);
        }
      },
    }),
  )
  async ingest(@UploadedFile() file: Express.Multer.File): Promise<IngestResponseDto> {
    if (!file) {
      throw new BadRequestException(
        'No file provided. Send file as multipart/form-data with field name "file"',
      );
    }

    this.logger.log(`Received file: ${file.originalname} (${file.size} bytes)`);

    const result = await this.ingestionService.ingest(file.path, file.originalname);

    return {
      ...result,
      message: `Successfully ingested "${result.filename}" into ${result.chunkCount} searchable chunks`,
    };
  }
}
