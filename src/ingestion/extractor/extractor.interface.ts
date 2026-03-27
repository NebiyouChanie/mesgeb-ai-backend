/**
 * Represents one page of extracted content.
 */
export interface ExtractedPage {
  pageNumber: number;
  content: string;
}

/**
 * Every extractor must implement this interface.
 * This is the contract — the pipeline only talks to IExtractor,
 * never to a specific extractor class directly.
 */
export interface IExtractor {
  /** Human-readable name for logging */
  readonly name: string;

  /** Returns true if this extractor can handle the given file */
  canHandle(filePath: string, mimeType: string): boolean;

  /** Extracts text content from the file, returning one entry per page */
  extract(filePath: string): Promise<ExtractedPage[]>;
}