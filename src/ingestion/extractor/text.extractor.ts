import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import { IExtractor, ExtractedPage } from './extractor.interface';

@Injectable()
export class TextExtractor implements IExtractor {
  readonly name = 'text';

  canHandle(filePath: string, mimeType: string): boolean {
    const lower = filePath.toLowerCase();
    return (
      lower.endsWith('.txt') ||
      lower.endsWith('.md') ||
      mimeType === 'text/plain' ||
      mimeType === 'text/markdown'
    );
  }

  async extract(filePath: string): Promise<ExtractedPage[]> {
    const content = fs.readFileSync(filePath, 'utf-8');
    // Plain text has no page concept — treat the whole file as page 1
    return [{ pageNumber: 1, content }];
  }
}
