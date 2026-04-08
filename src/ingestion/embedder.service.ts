import { Injectable, Logger } from '@nestjs/common';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { ChildChunk } from './chunker.service';

export interface EmbeddedChildChunk extends ChildChunk {
  vector: number[];
}

@Injectable()
export class EmbedderService {
  private readonly logger = new Logger(EmbedderService.name);

  constructor(private readonly embeddingService: EmbeddingService) {}

  /**
   * Embeds child chunks in batches.
   * Only child chunks are vectorised — parent chunks are fetched by ID at
   * query time after the child-level search resolves their parentChunkIndex.
   */
  async embedChunks(chunks: ChildChunk[], batchSize = 50): Promise<EmbeddedChildChunk[]> {
    const results: EmbeddedChildChunk[] = [];

    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const texts = batch.map((c) => c.content);

      this.logger.debug(
        `Embedding batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(chunks.length / batchSize)} ` +
        `(${batch.length} child chunks)`,
      );

      const vectors = await this.embeddingService.embedTexts(texts);

      for (let j = 0; j < batch.length; j++) {
        results.push({ ...batch[j], vector: vectors[j] });
      }
    }

    this.logger.debug(`Embedded ${results.length} child chunks total`);
    return results;
  }
}
