import { IsString, IsNotEmpty, IsOptional, IsUUID } from 'class-validator';

export class ChatRequestDto {
  @IsString()
  @IsNotEmpty()
  question: string;

  @IsOptional()
  @IsUUID()
  sessionId?: string;   // ← new: if omitted, a new session is created

  @IsOptional()
  @IsUUID()
  docId?: string;
}
