import { Injectable, Logger } from '@nestjs/common';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { AppConfigService } from '../config/config.service';

export interface ParentChunk {
  content: string;
  chunkIndex: number;
  pageNumber: number;
  pageEnd: number;
}

export interface ChildChunk {
  content: string;
  chunkIndex: number;
  parentChunkIndex: number;
  pageNumber: number;
}

export interface TwoLevelChunks {
  parentChunks: ParentChunk[];
  childChunks: ChildChunk[];
  strategy: string;
  recordCount: number | null;
}

// ─── Record pattern library ──────────────────────────────────────────────────

interface RecordPattern {
  name: string;
  /** Must use the `g` and `m` flags. Each match = start of a new record. */
  regex: RegExp;
}

/**
 * Patterns for detecting record boundaries in structured Ethiopian legal documents.
 * Ordered by specificity — first match wins.
 */
const RECORD_PATTERNS: RecordPattern[] = [
  {
    // Ethiopian case registry number: የመ/ቁ 12345, መ/ቁ. 12345, የሰ/መ/ቁ 98765, etc.
    name: 'eth_case_number',
    regex: /^[ \t]*(?:የ)?(?:ሰ\/)?መ[\/.]ቁ\.?[ \t]*[\d፩-፱]+/gm,
  },
  {
    // Numbered article/section headers common in Ethiopian proclamations and regulations:
    // አንቀጽ 1, አንቀጽ ፩, etc.
    name: 'eth_article',
    regex: /^[ \t]*አንቀጽ[ \t]+[\d፩-፱]+/gm,
  },
];

/** Separators that respect both Ethiopic and Latin punctuation. */
const SEPARATORS = ['\n\n', '\n', '። ', '፣ ', '፤ ', '፥ ', '. ', ', ', ' ', ''];

@Injectable()
export class ChunkerService {
  private readonly logger = new Logger(ChunkerService.name);

  constructor(private readonly config: AppConfigService) {}

  /**
   * Two-level chunking with automatic structure detection.
   *
   * 1. Merges all pages into one text and tries regex-based record detection.
   * 2. If records are found and pass boundary validation, splits on record
   *    boundaries — each record becomes one or more parent chunks.
   * 3. Otherwise falls back to narrative chunking (RecursiveCharacterTextSplitter).
   *
   * Returns the strategy used so it can be stored on DocumentEntity.
   */
  async chunkPages(
    pages: { pageNumber: number; content: string }[],
  ): Promise<TwoLevelChunks> {
    const { fullText, pageOffsets } = this.mergePages(pages);

    const detection = this.detectStructure(fullText);

    if (detection.records && detection.records.length > 1) {
      this.logger.log(
        `Structure detected: ${detection.strategy} → ${detection.records.length} records`,
      );
      return this.chunkByRecords(detection.strategy, detection.records, pageOffsets);
    }

    this.logger.debug('No structure detected, using narrative chunking');
    return this.chunkNarrative(pages);
  }

  // ─── Structure detection ───────────────────────────────────────────────────

  private detectStructure(fullText: string): {
    strategy: string;
    records: { content: string; startOffset: number }[] | null;
  } {
    for (const pattern of RECORD_PATTERNS) {
      // Reset regex state (global flag)
      pattern.regex.lastIndex = 0;
      const matches = [...fullText.matchAll(pattern.regex)];

      if (matches.length < 2) continue;

      const records: { content: string; startOffset: number }[] = [];

      // Text before the first match is a preamble (e.g. TOC, title page)
      if (matches[0].index! > 0) {
        const preamble = fullText.slice(0, matches[0].index!).trim();
        if (preamble.length > 100) {
          records.push({ content: preamble, startOffset: 0 });
        }
      }

      // Each match starts a new record; its content runs until the next match
      for (let i = 0; i < matches.length; i++) {
        const start = matches[i].index!;
        const end = i + 1 < matches.length ? matches[i + 1].index! : fullText.length;
        const content = fullText.slice(start, end).trim();
        if (content.length > 0) {
          records.push({ content, startOffset: start });
        }
      }

      if (this.validateRecordBoundaries(records)) {
        return { strategy: `record_regex:${pattern.name}`, records };
      }

      this.logger.debug(
        `Pattern "${pattern.name}" found ${matches.length} matches but failed boundary validation`,
      );
    }

    return { strategy: 'narrative', records: null };
  }

  // ─── Boundary validation ───────────────────────────────────────────────────

  /**
   * Sanity-checks detected records. Rejects splits that produce too many
   * tiny or wildly inconsistent records — a sign the regex misfired.
   */
  private validateRecordBoundaries(
    records: { content: string; startOffset: number }[],
  ): boolean {
    if (records.length < 2) return false;

    const sizes = records.map((r) => r.content.length);
    const medianSize = this.median(sizes);

    // Too many tiny records (< 50 chars) — likely false positives
    const tinyCount = sizes.filter((s) => s < 50).length;
    if (tinyCount > sizes.length * 0.3) {
      this.logger.warn(
        `Boundary validation failed: ${tinyCount}/${sizes.length} records under 50 chars`,
      );
      return false;
    }

    // Wildly inconsistent sizes — largest is 20× the median
    const maxSize = Math.max(...sizes);
    if (medianSize > 0 && maxSize > medianSize * 20) {
      this.logger.warn(
        `Boundary validation failed: max=${maxSize} vs median=${medianSize} (ratio ${(maxSize / medianSize).toFixed(1)})`,
      );
      return false;
    }

    return true;
  }

  private median(arr: number[]): number {
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  // ─── Record-based chunking ─────────────────────────────────────────────────

  private async chunkByRecords(
    strategy: string,
    records: { content: string; startOffset: number }[],
    pageOffsets: { pageNumber: number; start: number; end: number }[],
  ): Promise<TwoLevelChunks> {
    const childSplitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.config.childChunkSize,
      chunkOverlap: this.config.childChunkOverlap,
      separators: SEPARATORS,
    });

    const parentChunks: ParentChunk[] = [];
    const childChunks: ChildChunk[] = [];
    let globalParentIndex = 0;
    let globalChildIndex = 0;

    for (const record of records) {
      const size = record.content.length;
      const pageNumber = this.getPageNumber(record.startOffset, pageOffsets);
      const recordPreview = record.content.slice(0, 80).replace(/\n/g, ' ');

      if (size > this.config.recordSizeCeiling) {
        // Last-resort safety: record is so large it could blow the LLM context.
        // This likely means the boundary detector missed a split — log an error
        // and fall back to character-splitting for this one record only.
        this.logger.error(
          `Record exceeds ceiling (${size} chars > ${this.config.recordSizeCeiling}). ` +
          `Falling back to character-split. Boundary detection may be incorrect. ` +
          `Preview: "${recordPreview}"`,
        );

        const parentSplitter = new RecursiveCharacterTextSplitter({
          chunkSize: this.config.parentChunkSize,
          chunkOverlap: this.config.parentChunkOverlap,
          separators: SEPARATORS,
        });

        const parentSplits = await parentSplitter.splitText(record.content);
        const parentPages = this.resolveChildPages(record.content, record.startOffset, parentSplits, pageOffsets);
        for (let pi = 0; pi < parentSplits.length; pi++) {
          const parentContent = parentSplits[pi];
          if (!parentContent.trim()) continue;

          const parentChunkIndex = globalParentIndex++;
          const parentPage = parentPages[pi];
          parentChunks.push({
            content: parentContent,
            chunkIndex: parentChunkIndex,
            pageNumber: parentPage,
            pageEnd: parentPage,
          });

          const childSplits = await childSplitter.splitText(parentContent);
          const childPages = this.resolveChildPages(record.content, record.startOffset, childSplits, pageOffsets);
          for (let ci = 0; ci < childSplits.length; ci++) {
            if (!childSplits[ci].trim()) continue;
            childChunks.push({
              content: childSplits[ci],
              chunkIndex: globalChildIndex++,
              parentChunkIndex,
              pageNumber: childPages[ci],
            });
          }
        }
        continue;
      }

      if (size > this.config.recordSizeWarning) {
        this.logger.warn(
          `Large record: ${size} chars. Preview: "${recordPreview}"`,
        );
      }

      // Default path: entire record = one parent chunk
      const recordEndOffset = record.startOffset + record.content.length - 1;
      const pageEnd = this.getPageNumber(Math.max(0, recordEndOffset), pageOffsets);
      const parentChunkIndex = globalParentIndex++;
      parentChunks.push({
        content: record.content,
        chunkIndex: parentChunkIndex,
        pageNumber,
        pageEnd,
      });

      const childSplits = await childSplitter.splitText(record.content);
      const childPages = this.resolveChildPages(record.content, record.startOffset, childSplits, pageOffsets);
      for (let ci = 0; ci < childSplits.length; ci++) {
        if (!childSplits[ci].trim()) continue;
        childChunks.push({
          content: childSplits[ci],
          chunkIndex: globalChildIndex++,
          parentChunkIndex,
          pageNumber: childPages[ci],
        });
      }
    }

    this.logger.log(
      `Record-based chunking: ${records.length} records → ${parentChunks.length} parent, ${childChunks.length} child chunks`,
    );

    return { parentChunks, childChunks, strategy, recordCount: records.length };
  }

  // ─── Narrative chunking (fallback) ─────────────────────────────────────────

  private async chunkNarrative(
    pages: { pageNumber: number; content: string }[],
  ): Promise<TwoLevelChunks> {
    const parentSplitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.config.parentChunkSize,
      chunkOverlap: this.config.parentChunkOverlap,
      separators: SEPARATORS,
    });

    const childSplitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.config.childChunkSize,
      chunkOverlap: this.config.childChunkOverlap,
      separators: SEPARATORS,
    });

    const parentChunks: ParentChunk[] = [];
    const childChunks: ChildChunk[] = [];
    let globalParentIndex = 0;
    let globalChildIndex = 0;

    for (const page of pages) {
      if (!page.content.trim()) continue;

      const parentSplits = await parentSplitter.splitText(page.content);

      for (const parentContent of parentSplits) {
        if (!parentContent.trim()) continue;

        const parentChunkIndex = globalParentIndex++;
        parentChunks.push({
          content: parentContent,
          chunkIndex: parentChunkIndex,
          pageNumber: page.pageNumber,
          pageEnd: page.pageNumber,
        });

        const childSplits = await childSplitter.splitText(parentContent);

        for (const childContent of childSplits) {
          if (!childContent.trim()) continue;

          childChunks.push({
            content: childContent,
            chunkIndex: globalChildIndex++,
            parentChunkIndex,
            pageNumber: page.pageNumber,
          });
        }
      }
    }

    this.logger.debug(
      `Narrative chunking: ${pages.length} pages → ${parentChunks.length} parent, ${childChunks.length} child chunks`,
    );

    return { parentChunks, childChunks, strategy: 'narrative', recordCount: null };
  }

  // ─── Page helpers ──────────────────────────────────────────────────────────

  private mergePages(pages: { pageNumber: number; content: string }[]): {
    fullText: string;
    pageOffsets: { pageNumber: number; start: number; end: number }[];
  } {
    let fullText = '';
    const pageOffsets: { pageNumber: number; start: number; end: number }[] = [];

    for (const page of pages) {
      if (!page.content.trim()) continue;
      const start = fullText.length;
      fullText += page.content + '\n\n';
      pageOffsets.push({ pageNumber: page.pageNumber, start, end: fullText.length });
    }

    return { fullText, pageOffsets };
  }

  private getPageNumber(
    offset: number,
    pageOffsets: { pageNumber: number; start: number; end: number }[],
  ): number {
    for (const po of pageOffsets) {
      if (offset >= po.start && offset < po.end) return po.pageNumber;
    }
    return pageOffsets[pageOffsets.length - 1]?.pageNumber ?? 1;
  }

  /**
   * For each split text, find its position within the record and resolve
   * its page number. Uses sequential indexOf to handle overlapping splits.
   */
  private resolveChildPages(
    recordContent: string,
    recordStartOffset: number,
    splits: string[],
    pageOffsets: { pageNumber: number; start: number; end: number }[],
  ): number[] {
    const pages: number[] = [];
    let searchFrom = 0;
    for (const text of splits) {
      const idx = recordContent.indexOf(text, searchFrom);
      const absOffset = recordStartOffset + (idx >= 0 ? idx : searchFrom);
      pages.push(this.getPageNumber(absOffset, pageOffsets));
      if (idx >= 0) searchFrom = idx + 1;
    }
    return pages;
  }
}
