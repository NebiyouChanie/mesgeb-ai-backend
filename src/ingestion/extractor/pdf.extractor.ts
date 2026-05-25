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
   * Checks if a PDF is scanned or has a garbage OCR text layer.
   *
   * A PDF is treated as "scanned" (→ route to VLM) if:
   *  1. Too few characters per page (sparse/no text layer), OR
   *  2. The text layer is garbage — high punctuation density, runs of
   *     special characters, or non-ASCII content with almost no real
   *     Ethiopic Unicode (common in bad OCR of Amharic documents).
   */
  async isScanned(filePath: string, threshold = 50): Promise<boolean> {
    const pages = await this.extract(filePath, 'application/pdf');
    if (pages.length === 0) return true;

    const fullText = pages.map((p) => p.content).join(' ');
    const avgChars = fullText.length / pages.length;

    // Check 1: too few characters — classic scanned PDF
    if (avgChars < threshold) {
      this.logger.debug(
        `PDF scan detection: avg chars/page=${avgChars.toFixed(0)} < ${threshold} → scanned`,
      );
      return true;
    }

    // Check 2: garbage text layer detection
    const garbage = this.isGarbageTextLayer(fullText);
    if (garbage) {
      this.logger.debug(
        `PDF scan detection: avg chars/page=${avgChars.toFixed(0)} but text layer is garbage → scanned`,
      );
      return true;
    }

    this.logger.debug(
      `PDF scan detection: avg chars/page=${avgChars.toFixed(0)}, clean text → digital`,
    );
    return false;
  }

  /**
   * Detects garbage OCR text layers produced by bad embedded OCR.
   *
   * Heuristics:
   *  - **Punctuation density**: real text rarely exceeds 15% special chars;
   *    garbage OCR layers typically have 30%+ punctuation/symbols.
   *  - **Consecutive special chars**: runs of 3+ non-alphanumeric, non-space
   *    characters (e.g. `.-,..f-A--`) are extremely rare in real text.
   *  - **Ethiopic gap**: if the text contains non-ASCII characters but almost
   *    none are real Ethiopic Unicode (U+1200–U+139F), it's likely garbled
   *    Amharic from a bad OCR layer.
   */
  private isGarbageTextLayer(text: string): boolean {
    if (text.length < 200) return false;

    // Sample up to 5000 chars to keep this fast on large documents
    const sample = text.length > 5000 ? text.slice(0, 5000) : text;

    // --- Punctuation density ---
    const specialChars = sample.replace(/[\w\s\u1200-\u139F\u1380-\u139F\u2D80-\u2DDF]/gu, '');
    const punctuationRatio = specialChars.length / sample.length;

    // --- Consecutive special character runs (3+) ---
    const garbageRuns = sample.match(/[^\w\s\u1200-\u139F]{3,}/gu) ?? [];
    const garbageRunRatio = garbageRuns.length / (sample.length / 100);

    // --- Ethiopic gap: non-ASCII present but no real Ethiopic ---
    const nonAscii = sample.replace(/[\x00-\x7F]/g, '');
    const ethiopic = sample.match(/[\u1200-\u139F\u1380-\u139F\u2D80-\u2DDF]/gu) ?? [];
    const hasNonAscii = nonAscii.length > sample.length * 0.05;
    const ethiopicRatio = nonAscii.length > 0 ? ethiopic.length / nonAscii.length : 1;

    this.logger.debug(
      `Garbage detection: punctRatio=${(punctuationRatio * 100).toFixed(1)}%, ` +
      `garbageRuns=${garbageRuns.length}, ethiopicRatio=${(ethiopicRatio * 100).toFixed(1)}%`,
    );

    // Garbage if punctuation is very high
    if (punctuationRatio > 0.25) return true;

    // Garbage if too many runs of consecutive special chars
    if (garbageRunRatio > 2) return true;

    // Garbage if non-ASCII content exists but almost none of it is real Ethiopic
    if (hasNonAscii && ethiopicRatio < 0.1) return true;

    return false;
  }
}
