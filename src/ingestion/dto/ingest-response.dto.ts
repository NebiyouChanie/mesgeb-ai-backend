export class IngestResponseDto {
  docId: string;
  filename: string;
  pages: number;
  chunkCount: number;
  extractor: string;
  message: string;
}
