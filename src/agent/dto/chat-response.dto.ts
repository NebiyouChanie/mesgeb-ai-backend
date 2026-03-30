export class SourceDto {
  filename: string;
  pageNumber: number;
  excerpt: string;
}

export class ChatResponseDto {
  answer: string;
  sources: SourceDto[];
}
