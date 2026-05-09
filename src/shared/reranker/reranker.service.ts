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
      // Log a warning: without reranking the quality gate is unreliable (degraded mode).
      this.logger.warn('Reranker skipped (Cohere disabled) — results are not quality-gated');
      return chunks;
    }
    

    const cohere = new CohereClient({ token: this.config.cohereApiKey });

    const response = await cohere.rerank({
      model:     this.config.cohereRerankModel,
      query:     question,
      documents: chunks.map((c) => c.content),
      topN:      chunks.length, // rank all; apply threshold ourselves below
    });

    const reranked = response.results.map((r) => ({
      ...chunks[r.index],
      score: r.relevanceScore, // caller sets this as rerankScore on AnswerSource
    }));

    const threshold = this.config.rerankerMinScore;
    const filtered  = reranked.filter((c) => c.score >= threshold);

    this.logger.debug(
      `Rerank: ${chunks.length} candidates → ${filtered.length} above threshold ${threshold}`,
    );

    return filtered;  // may be empty — caller handles the no-results path
  }
}
