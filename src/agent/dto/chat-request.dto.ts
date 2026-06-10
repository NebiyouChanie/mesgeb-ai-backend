import { IsString, IsNotEmpty, IsOptional, IsUUID, MaxLength } from 'class-validator';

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
}
