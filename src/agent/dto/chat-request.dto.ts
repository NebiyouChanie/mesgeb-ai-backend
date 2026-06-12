import { IsString, IsNotEmpty, IsOptional, IsUUID, IsArray, MaxLength } from 'class-validator';

export class ChatRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20_000)
  question: string;

  @IsOptional()
  @IsUUID()
  sessionId?: string;   // ← new: if omitted, a new session is created

  @IsOptional()
  @IsUUID()
  docId?: string;

  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  fileIds?: string[];
}
