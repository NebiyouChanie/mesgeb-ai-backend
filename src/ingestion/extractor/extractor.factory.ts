import { Injectable, Logger } from '@nestjs/common';
import { IExtractor } from './extractor.interface';
import { PdfExtractor } from './pdf.extractor';
import { TextExtractor } from './text.extractor';

@Injectable()
export class ExtractorFactory {
  private readonly logger = new Logger(ExtractorFactory.name);

  constructor(
    private readonly pdfExtractor: PdfExtractor,
    private readonly textExtractor: TextExtractor,
    // Add UnstructuredExtractor here in Phase 8
  ) {}

  /**
   * Returns the appropriate extractor for the given file.
   * Throws if no extractor supports the file type.
   */
  getExtractor(filePath: string, mimeType: string): IExtractor {
    const extractors: IExtractor[] = [
      this.pdfExtractor,
      this.textExtractor,
    ];

    const match = extractors.find((e) => e.canHandle(filePath, mimeType));

    if (!match) {
      throw new Error(
        `No extractor available for file: ${filePath} (mimeType: ${mimeType})`,
      );
    }

    this.logger.debug(`Selected extractor "${match.name}" for: ${filePath}`);
    return match;
  }
}
