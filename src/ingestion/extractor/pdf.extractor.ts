import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import { PDFParse } from 'pdf-parse';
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

  async extract(filePath: string, _mimeType: string): Promise<ExtractedPage[]> {
    this.logger.debug(`Extracting PDF: ${filePath}`);

    const buffer = fs.readFileSync(filePath);
    const parser = new PDFParse({ data: buffer });
    const result = await parser.getText();
    await parser.destroy();

    const pages: ExtractedPage[] = result.pages.map((p) => ({
      pageNumber: p.num,
      content: p.text,
    }));

    this.logger.debug(`Extracted ${pages.length} pages from PDF`);
    return pages;
  }

  /**
   * Checks if a PDF is scanned (image-based) or digital (text-based).
   * If avg chars per page is below threshold, it's likely scanned.
   */
  async isScanned(filePath: string, threshold = 50): Promise<boolean> {
    const pages = await this.extract(filePath, 'application/pdf');
    if (pages.length === 0) return true;

    const avgChars = pages.reduce((sum, p) => sum + p.content.length, 0) / pages.length;
    const scanned = avgChars < threshold;

    this.logger.debug(
      `PDF scan detection: avg chars/page=${avgChars.toFixed(0)}, scanned=${scanned}`,
    );

    return scanned;
  }
}
