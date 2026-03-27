import { Injectable, Logger } from '@nestjs/common';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { TextChunk } from './chunker.service';

export interface EmbeddedChunk extends TextChunk {
  vector: number[];
}

@Injectable()
export class EmbedderService {
  private readonly logger = new Logger(EmbedderService.name);

  constructor(private readonly embeddingService: EmbeddingService) {}

  /**
   * Embeds all chunks in batches.
   * Batching avoids hitting API rate limits and is more efficient.
   */
  async embedChunks(chunks: TextChunk[], batchSize = 50): Promise<EmbeddedChunk[]> {
    const results: EmbeddedChunk[] = [];

    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const texts = batch.map((c) => c.content);

      this.logger.debug(
        `Embedding batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(chunks.length / batchSize)} ` +
        `(${batch.length} chunks)`,
      );

      const vectors = await this.embeddingService.embedTexts(texts);

      for (let j = 0; j < batch.length; j++) {
        results.push({
          ...batch[j],
          vector: vectors[j],
        });
      }
    }

    this.logger.debug(`Embedded ${results.length} chunks total`);
    return results;
  }
}
