import { Injectable, Logger } from '@nestjs/common';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { AppConfigService } from '../config/config.service';

export interface ParentChunk {
  content: string;
  chunkIndex: number;
  pageNumber: number;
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
}

@Injectable()
export class ChunkerService {
  private readonly logger = new Logger(ChunkerService.name);

  constructor(private readonly config: AppConfigService) {}

  /**
   * Two-level chunking strategy:
   *  - Parent chunks (~2500 chars): sent to the LLM for rich context
   *  - Child chunks (~500 chars): vectorised and searched for precise matching
   *
   * Each child knows its parent index so we can look up the full parent
   * context after child-level retrieval.
   */
  async chunkPages(
    pages: { pageNumber: number; content: string }[],
  ): Promise<TwoLevelChunks> {
    const parentSplitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.config.parentChunkSize,
      chunkOverlap: this.config.parentChunkOverlap,
      separators: ['\n\n', '\n', '. ', ', ', ' ', ''],
    });

    const childSplitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.config.childChunkSize,
      chunkOverlap: this.config.childChunkOverlap,
      separators: ['\n\n', '\n', '. ', ', ', ' ', ''],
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
      `Chunked ${pages.length} pages → ${parentChunks.length} parent chunks, ${childChunks.length} child chunks`,
    );

    return { parentChunks, childChunks };
  }
}
