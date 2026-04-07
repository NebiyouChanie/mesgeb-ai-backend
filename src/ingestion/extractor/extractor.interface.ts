/**
 * Represents one page of extracted content.
 * VLM extraction enriches pages with language and handwriting metadata.
 */
export interface ExtractedPage {
  pageNumber: number;
  content: string;
  language?: 'amharic' | 'english' | 'mixed';
  hasHandwriting?: boolean;
}

/**
 * Every extractor must implement this interface.
 * The pipeline talks only to IExtractor — never to a specific extractor directly.
 */
export interface IExtractor {
  readonly name: string;
  canHandle(filePath: string, mimeType: string): boolean;
  extract(filePath: string, mimeType: string): Promise<ExtractedPage[]>;
}
