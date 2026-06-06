import { IsString, IsNotEmpty, IsOptional, IsIn, IsUUID } from 'class-validator';

class ExportMetadataDto {
  @IsOptional()
  @IsIn(['am', 'en', 'am+en'])
  language?: 'am' | 'en' | 'am+en';

  @IsOptional()
  @IsString()
  date?: string;

  @IsOptional()
  @IsString()
  recipientName?: string;

  @IsOptional()
  @IsString()
  senderName?: string;
}

export class ExportDocumentDto {
  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsNotEmpty()
  content: string;

  @IsOptional()
  metadata?: ExportMetadataDto;

  /** If provided, uses template-based generation instead of Markdown. */
  @IsOptional()
  @IsUUID()
  templateId?: string;
}
