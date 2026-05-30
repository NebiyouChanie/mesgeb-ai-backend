import { Injectable, Logger } from '@nestjs/common';
import { SystemMessage, HumanMessage } from '@langchain/core/messages';

import { AppConfigService } from '../../config/config.service';
import { LangchainService } from '../llm/langchain.service';
import { LangfuseService } from '../langfuse/langfuse.service';
import { UsageTrackingService } from '../../usage/usage-tracking.service';
import { UsageEventType } from '../../usage/entities/usage-event.entity';
import { ModelIdentifier } from '../llm/model.types';
import type { AnswerSource } from '../../agent/graph/state';

/**
 * Checks whether the generated answer is grounded in the retrieved sources.
 * Runs as fire-and-forget after generation — does NOT add latency to the response.
 *
 * Results are logged and scored in Langfuse for offline analysis.
 * Enabled via FAITHFULNESS_CHECK_ENABLED=true (off by default).
 */
@Injectable()
export class FaithfulnessCheckerService {
  private readonly logger = new Logger(FaithfulnessCheckerService.name);

  constructor(
    private readonly langchain: LangchainService,
    private readonly langfuse: LangfuseService,
    private readonly config: AppConfigService,
    private readonly usageTracking: UsageTrackingService,
  ) {}

  /**
   * Fire-and-forget entry point. Call after generation completes.
   * Does nothing if the feature flag is off.
   */
  checkAsync(
    question: string,
    answer: string,
    sources: AnswerSource[],
    traceId?: string,
    orgId?: string | null,
  ): void {
    if (!this.config.faithfulnessCheckEnabled) return;
    if (!answer || sources.length === 0) return;

    this.runCheck(question, answer, sources, traceId, orgId).catch((err) =>
      this.logger.warn(`Faithfulness check failed: ${err.message}`),
    );
  }

  private async runCheck(
    question: string,
    answer: string,
    sources: AnswerSource[],
    traceId?: string,
    orgId?: string | null,
  ): Promise<void> {
    const llm = this.langchain.getModel(
      (this.config.faithfulnessModel as ModelIdentifier) ?? ModelIdentifier.GEMINI_2_5_FLASH,
    );

    const context = sources
      .map((s) => s.excerpt)
      .filter(Boolean)
      .join('\n---\n');

    const response = await llm.invoke([
      new SystemMessage(
        'You are a faithfulness evaluator. Given a question, an answer, and the source documents ' +
        'used to generate the answer, evaluate whether every factual claim in the answer is ' +
        'explicitly supported by the sources.\n\n' +
        'Return JSON only: { "score": <number 0-1>, "unsupported_claims": ["claim1", ...] }\n' +
        'score 1.0 = fully grounded, 0.0 = fully hallucinated. No markdown, no explanation.',
      ),
      new HumanMessage(
        `Question: ${question}\n\nSources:\n${context}\n\nAnswer:\n${answer}`,
      ),
    ]);

    // Track token usage (fire-and-forget)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const usage = (response as any).usage_metadata;
    if (usage && orgId) {
      this.usageTracking.trackUsage({
        orgId,
        eventType: UsageEventType.FAITHFULNESS_CHECK,
        inputTokens: usage.input_tokens ?? null,
        outputTokens: usage.output_tokens ?? null,
        totalTokens: usage.total_tokens ?? null,
        model: (this.config.faithfulnessModel as string) ?? 'gemini-2.5-flash',
      });
    }

    const raw = typeof response.content === 'string' ? response.content : '';
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) {
      this.logger.warn('Faithfulness check returned unparseable response');
      return;
    }

    const result = JSON.parse(match[0]);
    const score: number = typeof result.score === 'number' ? result.score : 0;
    const unsupported: string[] = Array.isArray(result.unsupported_claims)
      ? result.unsupported_claims
      : [];

    // Log to Langfuse
    if (traceId) {
      this.langfuse.scoreNumeric(traceId, 'faithfulness', score);
    }

    if (score < 0.7 && unsupported.length > 0) {
      this.logger.warn(
        `Low faithfulness (${score.toFixed(2)}) for: "${question.slice(0, 60)}"`,
        { unsupportedClaims: unsupported },
      );
    } else {
      this.logger.log(
        `Faithfulness OK (${score.toFixed(2)}) for: "${question.slice(0, 60)}"`,
      );
    }
  }
}
