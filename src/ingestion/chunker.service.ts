import { Injectable, Logger } from '@nestjs/common';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { AppConfigService } from '../config/config.service';

export interface TextChunk {
  content: string;
  chunkIndex: number;
  pageNumber: number;
}

@Injectable()
export class ChunkerService {
  private readonly logger = new Logger(ChunkerService.name);

  constructor(private readonly config: AppConfigService) {}

  /**
   * Splits an array of pages into overlapping chunks.
   * Preserves the page number of the original source for each chunk.
   */
  async chunkPages(
    pages: { pageNumber: number; content: string }[],
  ): Promise<TextChunk[]> {
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: this.config.chunkSize,
      chunkOverlap: this.config.chunkOverlap,
      separators: ['\n\n', '\n', '. ', ', ', ' ', ''],
    });

    const allChunks: TextChunk[] = [];
    let globalChunkIndex = 0;

    for (const page of pages) {
      if (!page.content.trim()) continue;

      const splits = await splitter.splitText(page.content);

      for (const split of splits) {
        if (!split.trim()) continue;

        allChunks.push({
          content:    split,
          chunkIndex: globalChunkIndex++,
          pageNumber: page.pageNumber,
        });
      }
    }

    this.logger.debug(
      `Chunked ${pages.length} pages into ${allChunks.length} chunks`,
    );

    return allChunks;
  }
}
