import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

export class PageCorrectionDto {
  /** Must match the pageNumber stored in HitlReviewEntity. */
  @IsInt()
  pageNumber: number;

  /**
   * The corrected, clean transcription for this page.
   * All [HAND_WRITTEN: …] markers have been resolved by the reviewer.
   */
  @IsString()
  confirmedText: string;
}

export class ConfirmReviewDto {
  /**
   * One entry per page that was under review.
   * Omit or send [] to keep only AI text with [HAND_WRITTEN:] markers stripped.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PageCorrectionDto)
  pages?: PageCorrectionDto[];
}
