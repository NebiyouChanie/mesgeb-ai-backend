import { Injectable } from '@nestjs/common';

@Injectable()
export class CleanerService {
  /**
   * Cleans raw extracted text from a single page.
   * Removes noise that would degrade chunking and retrieval quality.
   */
  clean(rawText: string): string {
    let text = rawText;

    // Normalize Unicode whitespace characters to regular space
    text = text.replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ');

    // Remove null bytes and other control characters (keep newlines and tabs)
    text = text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

    // Collapse multiple spaces into one
    text = text.replace(/ {2,}/g, ' ');

    // Collapse more than 2 consecutive newlines into 2
    text = text.replace(/\n{3,}/g, '\n\n');

    // Remove lines that are purely page numbers (e.g., "- 12 -", "Page 12", "12")
    text = text
      .split('\n')
      .filter((line) => !this.isPageNumberLine(line))
      .join('\n');

    // Trim leading and trailing whitespace
    text = text.trim();

    return text;
  }

  private isPageNumberLine(line: string): boolean {
    const trimmed = line.trim();
    // Pure number
    if (/^\d+$/.test(trimmed)) return true;
    // "Page 12" or "Page 12 of 50"
    if (/^page\s+\d+(\s+of\s+\d+)?$/i.test(trimmed)) return true;
    // "- 12 -" or "– 12 –"
    if (/^[-–]\s*\d+\s*[-–]$/.test(trimmed)) return true;
    return false;
  }
}
