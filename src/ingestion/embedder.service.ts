import { Injectable, Logger } from '@nestjs/common';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { ChildChunk } from './chunker.service';

export interface EmbeddedChildChunk extends ChildChunk {
  vector: number[];
}

export interface EmbedChunksResult {
  chunks: EmbeddedChildChunk[];
  tokensUsed: number;
}

@Injectable()
export class EmbedderService {
  private readonly logger = new Logger(EmbedderService.name);

  constructor(private readonly embeddingService: EmbeddingService) {}

  /**
   * Embeds child chunks in batches.
   * Only child chunks are vectorised — parent chunks are fetched by ID at
   * query time after the child-level search resolves their parentChunkIndex.
   *
   * Logs token usage per batch. For OpenAI models the count is exact (from
   * the API response). For Google/Ollama it is a chars÷4 estimate.
   */
  async embedChunks(
    chunks: ChildChunk[],
    batchSize = 50,
    onBatchProgress?: (completedBatches: number, totalBatches: number) => void,
  ): Promise<EmbedChunksResult> {
    const results: EmbeddedChildChunk[] = [];
    const totalBatches = Math.ceil(chunks.length / batchSize);
    let totalTokens = 0;
    let usageSource: 'api' | 'estimate' = 'estimate';

    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      const texts = batch.map((c) => c.content);
      const batchNum = Math.floor(i / batchSize) + 1;

      this.logger.debug(`Embedding batch ${batchNum}/${totalBatches} (${batch.length} chunks)`);

      const { vectors, usage } = await this.embeddingService.embedTextsWithUsage(texts);

      totalTokens += usage.totalTokens;
      usageSource = usage.source;

      this.logger.debug(
        `Batch ${batchNum} — ${usage.totalTokens.toLocaleString()} tokens [${usage.source}], vectors=${vectors.length}, dims=${vectors[0]?.length ?? 0}`,
      );

      for (let j = 0; j < batch.length; j++) {
        const vec = vectors[j];
        if (!vec || vec.length === 0) {
          this.logger.error(`Empty vector for chunk ${j} in batch ${batchNum} — text length=${texts[j].length}`);
        }
        results.push({ ...batch[j], vector: vec ?? [] });
      }

      onBatchProgress?.(batchNum, totalBatches);
    }

    this.logger.log(
      `Embedded ${results.length} chunks — total ~${totalTokens.toLocaleString()} tokens [${usageSource}]`,
    );

    return { chunks: results, tokensUsed: totalTokens };
  }
}
