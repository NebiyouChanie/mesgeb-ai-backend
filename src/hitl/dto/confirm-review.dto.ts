export class PageCorrectionDto {
  /** Must match the pageNumber stored in HitlReviewEntity. */
  pageNumber: number;

  /**
   * The corrected, clean transcription for this page.
   * All [HAND_WRITTEN: …] markers have been resolved by the reviewer.
   */
  confirmedText: string;
}

export class ConfirmReviewDto {
  /** One entry per page that was under review. */
  pages: PageCorrectionDto[];
}
