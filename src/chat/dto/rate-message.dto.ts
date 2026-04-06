import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class RateMessageDto {
  @IsBoolean()
  rating: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}
