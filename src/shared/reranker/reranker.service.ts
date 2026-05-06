import { Injectable, Logger } from '@nestjs/common';
import { CohereClient } from 'cohere-ai';
import { AppConfigService } from '../../config/config.service';

/**
 * A document chunk that can be passed to the reranker.
 * Must have at minimum `content` and `score`. All other fields are passed through unchanged.
 */
export interface RetrievedChunk {
  content: string;
  filename: string;
  pageNumber: number;
  score: number;
  docId: string;
}

@Injectable()
export class RerankerService {
  private readonly logger = new Logger(RerankerService.name);

  constructor(private readonly config: AppConfigService) {}

  async rerank(question: string, chunks: RetrievedChunk[]): Promise<RetrievedChunk[]> {
    if (!this.config.cohereEnabled || !this.config.cohereApiKey || chunks.length === 0) {
      return chunks;
    }

    const cohere = new CohereClient({ token: this.config.cohereApiKey });

    const response = await cohere.rerank({
      model:     this.config.cohereRerankModel,
      query:     question,
      documents: chunks.map((c) => c.content),
      topN:      chunks.length,
    });

    const reranked = response.results.map((r) => ({
      ...chunks[r.index],
      score: r.relevanceScore,
    }));

    this.logger.debug(`Reranked ${chunks.length} chunks with Cohere`);

    const THRESHOLD = 0.3;
    const filtered = reranked.filter((c) => c.score >= THRESHOLD);

    return filtered.length > 0 ? filtered : reranked.slice(0, 1);
  }
}
