export class SourceDto {
  filename: string;
  pageNumber: number;
  excerpt: string;
}

export class ChatResponseDto {
  sessionId: string;   // ← new: returned so client knows which session to continue
  answer: string;
  sources: SourceDto[];
}
