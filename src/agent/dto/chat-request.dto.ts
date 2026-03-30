import { IsString, IsNotEmpty, IsOptional, IsUUID } from 'class-validator';

export class ChatRequestDto {
  @IsString()
  @IsNotEmpty()
  question: string;

  @IsOptional()
  @IsUUID()
  docId?: string;
}
