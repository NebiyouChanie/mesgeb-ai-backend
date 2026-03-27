import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParse = require('pdf-parse');
import { IExtractor, ExtractedPage } from './extractor.interface';

@Injectable()
export class PdfExtractor implements IExtractor {
  readonly name = 'pdf-parse';
  private readonly logger = new Logger(PdfExtractor.name);

  canHandle(filePath: string, mimeType: string): boolean {
    return (
      filePath.toLowerCase().endsWith('.pdf') ||
      mimeType === 'application/pdf'
    );
  }

  async extract(filePath: string): Promise<ExtractedPage[]> {
    this.logger.debug(`Extracting PDF: ${filePath}`);

    const buffer = fs.readFileSync(filePath);
    const pages: ExtractedPage[] = [];

    // pdf-parse extracts the full text with a render callback per page
    await pdfParse(buffer, {
      pagerender: (pageData) => {
        return pageData.getTextContent().then((textContent: any) => {
          const pageText = textContent.items
            .map((item: any) => item.str)
            .join(' ');

          pages.push({
            pageNumber: pageData.pageIndex + 1,
            content: pageText,
          });

          return pageText;
        });
      },
    });

    this.logger.debug(`Extracted ${pages.length} pages from PDF`);
    return pages;
  }

  /**
   * Checks if a PDF is scanned (image-based) or digital (text-based).
   * If avg chars per page is below threshold, it's likely a scanned PDF.
   */
  async isScanned(filePath: string, threshold = 50): Promise<boolean> {
    const pages = await this.extract(filePath);
    if (pages.length === 0) return true;

    const avgChars = pages.reduce((sum, p) => sum + p.content.length, 0) / pages.length;
    const scanned = avgChars < threshold;

    this.logger.debug(
      `PDF scan detection: avg chars/page=${avgChars.toFixed(0)}, scanned=${scanned}`,
    );

    return scanned;
  }
}
