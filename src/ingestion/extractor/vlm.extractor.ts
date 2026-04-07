import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { fromPath } from 'pdf2pic';
import { HumanMessage } from '@langchain/core/messages';
import { LangchainService } from '../../shared/llm/langchain.service';
import { AppConfigService } from '../../config/config.service';
import { IExtractor, ExtractedPage } from './extractor.interface';

const VLM_EXTRACTION_PROMPT = `You are a literal OCR engine. Focus ONLY on the pixels of \
the provided image. Do NOT use outside knowledge of Amharic literature, poetry, or any other \
domain. Transcribe the Fidel characters exactly as they appear, even if they don't rhyme or \
make sense to you. You are an expert document transcriber specializing in \
Ethiopian government and business documents.

Extract ALL text from this document page. Follow these rules:

1. PRESERVE the original language exactly (Amharic, English, or mixed)
2. For handwritten text, transcribe ONLY what you can clearly read. If a character or
   word is ambiguous or unclear, write [UNCLEAR] in its place. Never guess or fill in
   text from memory — accuracy is more important than completeness.
3. For Amharic Fidel script, only transcribe characters you can clearly identify.
   Mark uncertain characters as [UNCLEAR] rather than substituting similar-looking ones.
4. Describe visual elements in [brackets]:
   - [STAMP: Organization name if readable]
   - [SIGNATURE: Name if readable]
   - [LOGO: Description]
   - [TABLE: rows x cols summary]
5. Preserve document structure: headers, paragraphs, lists, tables
6. For tables, use markdown table format
7. Note the language of each section if the page mixes languages

Output the transcription only. No commentary.`;

interface PageImage {
  pageNumber: number;
  base64DataUrl: string;
}

@Injectable()
export class VlmExtractor implements IExtractor {
  readonly name = 'vlm';
  private readonly logger = new Logger(VlmExtractor.name);

  constructor(
    private readonly langchainService: LangchainService,
    private readonly config: AppConfigService,
  ) {}

  canHandle(filePath: string, mimeType: string): boolean {
    return (
      mimeType.startsWith('image/') ||
      filePath.toLowerCase().endsWith('.png') ||
      filePath.toLowerCase().endsWith('.jpg') ||
      filePath.toLowerCase().endsWith('.jpeg')
    );
  }

  async extract(filePath: string, mimeType: string): Promise<ExtractedPage[]> {
    this.logger.log(`VLM extraction starting: ${path.basename(filePath)}`);

    const pages = await this.splitToPageImages(filePath, mimeType);
    const maxPages = this.config.vlmMaxPages;
    const limited = pages.slice(0, maxPages);

    if (pages.length > maxPages) {
      this.logger.warn(
        `Document has ${pages.length} pages; capped at ${maxPages} (VLM_MAX_PAGES)`,
      );
    }

    const batchSize = this.config.vlmBatchSize;
    const results: ExtractedPage[] = [];

    for (let i = 0; i < limited.length; i += batchSize) {
      const batch = limited.slice(i, i + batchSize);
      this.logger.debug(
        `Processing pages ${i + 1}–${Math.min(i + batchSize, limited.length)} of ${limited.length}`,
      );

      const settled = await Promise.allSettled(
        batch.map((page) => this.extractPage(page)),
      );

      for (const outcome of settled) {
        if (outcome.status === 'fulfilled') {
          results.push(outcome.value);
        } else {
          this.logger.warn(`Page extraction failed: ${outcome.reason}`);
        }
      }
    }

    this.logger.log(
      `VLM extraction complete: ${results.length}/${limited.length} pages succeeded`,
    );
    return results;
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private async splitToPageImages(
    filePath: string,
    mimeType: string,
  ): Promise<PageImage[]> {
    if (mimeType.startsWith('image/')) {
      const buffer = fs.readFileSync(filePath);
      const ext = path.extname(filePath).replace('.', '') || 'png';
      const base64DataUrl = `data:image/${ext};base64,${buffer.toString('base64')}`;
      return [{ pageNumber: 1, base64DataUrl }];
    }

    // PDF → page images via pdf2pic
    const tempDir = fs.mkdtempSync(path.join('/tmp', 'vlm-'));
    const converter = fromPath(filePath, {
      density: 200,
      format: 'png',
      width: 2048,
      height: 2048,
      saveFilename: 'page',
      savePath: tempDir,
    });

    // pdf2pic requires knowing the page count first; use bulk convert
    const output = await converter.bulk(-1, { responseType: 'base64' });

    return output.map((result, idx) => ({
      pageNumber: idx + 1,
      base64DataUrl: `data:image/png;base64,${result.base64 ?? ''}`,
    }));
  }

  private async extractPage(page: PageImage): Promise<ExtractedPage> {
    const model = this.langchainService.getVisionModel();

    const response = await model.invoke([
      new HumanMessage({
        content: [
          { type: 'text', text: VLM_EXTRACTION_PROMPT },
          { type: 'image_url', image_url: { url: page.base64DataUrl } },
        ],
      }),
    ]);

    const content = response.content.toString();

    return {
      pageNumber: page.pageNumber,
      content,
      language: this.detectLanguage(content),
      hasHandwriting: this.detectHandwriting(content),
    };
  }

  private detectLanguage(text: string): 'amharic' | 'english' | 'mixed' {
    // Amharic Ethiopic Unicode block: U+1200–U+137F
    const amharicChars = (text.match(/[\u1200-\u137F]/g) ?? []).length;
    const latinChars = (text.match(/[a-zA-Z]/g) ?? []).length;
    const total = amharicChars + latinChars;

    if (total === 0) return 'english';
    const amharicRatio = amharicChars / total;

    if (amharicRatio > 0.7) return 'amharic';
    if (amharicRatio < 0.3) return 'english';
    return 'mixed';
  }

  private detectHandwriting(text: string): boolean {
    // The VLM prompt instructs it to mention handwriting explicitly
    return /handwrit|handwritten|written by hand/i.test(text);
  }

}
