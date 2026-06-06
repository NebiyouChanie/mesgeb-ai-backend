import { IsString, IsNotEmpty, IsOptional, IsUUID } from 'class-validator';

export class ExportDocumentDto {
  @IsString()
  @IsNotEmpty()
  title: string;

  /** JSON-serialized array of structured IR blocks. */
  @IsString()
  @IsNotEmpty()
  content: string;

  /** If provided, uses the template's style for rendering. */
  @IsOptional()
  @IsUUID()
  templateId?: string;
}
