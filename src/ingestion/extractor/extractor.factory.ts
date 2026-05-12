import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../config/config.service';
import { IExtractor } from './extractor.interface';
import { PdfExtractor } from './pdf.extractor';
import { TextExtractor } from './text.extractor';
import { VlmExtractor } from './vlm.extractor';

@Injectable()
export class ExtractorFactory {
  private readonly logger = new Logger(ExtractorFactory.name);

  constructor(
    private readonly pdfExtractor: PdfExtractor,
    private readonly textExtractor: TextExtractor,
    private readonly vlmExtractor: VlmExtractor,
    private readonly config: AppConfigService,
  ) {}

  /**
   * Returns the appropriate extractor for the given file.
   *
   * Routing logic:
   *   image/*                      → VlmExtractor (always)
   *   PDF + ingestionMethod='vlm'  → VlmExtractor (user explicitly chose full OCR)
   *   PDF + ingestionMethod='auto' → scan-detect: VlmExtractor if scanned, else PdfExtractor
   *   .txt / .md                   → TextExtractor
   */
  async getExtractor(
    filePath: string,
    mimeType: string,
    ingestionMethod: 'auto' | 'vlm' = 'auto',
  ): Promise<IExtractor> {
    if (this.isImage(mimeType)) {
      this.logger.debug(`Image file → VLM extractor`);
      return this.vlmExtractor;
    }

    if (this.isPdf(mimeType, filePath)) {
      if (ingestionMethod === 'vlm') {
        this.logger.debug(`PDF + ingestionMethod=vlm → VLM extractor (all pages)`);
        return this.vlmExtractor;
      }

      // auto: detect per document whether it is scanned
      if (this.config.vlmEnabled) {
        const scanned = await this.pdfExtractor.isScanned(filePath);
        if (scanned) {
          this.logger.debug(`Scanned PDF detected → VLM extractor`);
          return this.vlmExtractor;
        }
      }
      this.logger.debug(`Digital PDF → pdf-parse extractor`);
      return this.pdfExtractor;
    }

    if (this.textExtractor.canHandle(filePath, mimeType)) {
      this.logger.debug(`Text file → text extractor`);
      return this.textExtractor;
    }

    throw new Error(
      `No extractor available for: ${filePath} (mimeType: ${mimeType})`,
    );
  }

  private isImage(mimeType: string): boolean {
    return mimeType.startsWith('image/');
  }

  private isPdf(mimeType: string, filePath: string): boolean {
    return (
      mimeType === 'application/pdf' ||
      filePath.toLowerCase().endsWith('.pdf')
    );
  }
}
