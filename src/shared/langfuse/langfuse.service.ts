import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Langfuse } from 'langfuse';
import CallbackHandler from 'langfuse-langchain';
import { AppConfigService } from '../../config/config.service';

/** Re-exported so callers don't need to depend on langfuse-core directly. */
export type LangfuseTrace = ReturnType<Langfuse['trace']>;

@Injectable()
export class LangfuseService implements OnModuleDestroy {
  private readonly logger = new Logger(LangfuseService.name);
  private readonly client: Langfuse;
  private readonly enabled: boolean;

  constructor(private readonly config: AppConfigService) {
    this.enabled = !!config.langfuse.publicKey && !!config.langfuse.secretKey;

    this.client = new Langfuse({
      publicKey:  config.langfuse.publicKey  ?? '',
      secretKey:  config.langfuse.secretKey  ?? '',
      baseUrl:    config.langfuse.baseUrl    ?? 'https://cloud.langfuse.com',
      enabled:    this.enabled,
    });

    if (this.enabled) {
      this.logger.log(`Langfuse tracing enabled — ${config.langfuse.baseUrl ?? 'https://cloud.langfuse.com'}`);
    } else {
      this.logger.warn('Langfuse tracing disabled — LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY not set');
    }
  }

  /**
   * Creates a top-level trace for one RAG chat turn.
   * Returns the trace client — use `.id` to persist the trace ID.
   */
  createTrace(sessionId: string, question: string, userId: string): LangfuseTrace {
    return this.client.trace({
      id:       `${sessionId}-${Date.now()}`,
      name:     'rag-chat',
      userId,
      input:    question,
      metadata: { sessionId },
    });
  }

  /**
   * Creates a top-level trace for an ingestion pipeline operation
   * (auto-analysis, embedding, etc.). Separate from chat traces.
   */
  createIngestionTrace(docId: string, operation: string): LangfuseTrace {
    return this.client.trace({
      id:       `ingest-${docId}-${Date.now()}`,
      name:     `ingestion:${operation}`,
      metadata: { docId, operation },
    });
  }

  /**
   * Returns a LangChain CallbackHandler that automatically traces an LLM call
   * (prompt, response, token counts, latency) as a child span of the trace.
   */
  getCallbackHandler(trace: LangfuseTrace, spanName: string): CallbackHandler {
    return new CallbackHandler({ root: trace });
  }

  /**
   * Attaches a user rating score to a trace. Called from Phase 18.
   */
  scoreTrace(traceId: string, rating: boolean, comment?: string): void {
    const trace = this.client.trace({ id: traceId });
    trace.score({
      name:     'user_feedback',
      value:    rating ? 'positive' : 'negative',
      dataType: 'CATEGORICAL',
      comment,
    });
  }

  /**
   * Attaches a numeric score (0–1) to a trace. Used by FaithfulnessCheckerService.
   */
  scoreNumeric(traceId: string, name: string, value: number): void {
    if (!this.enabled) return;
    const trace = this.client.trace({ id: traceId });
    trace.score({ name, value, dataType: 'NUMERIC' });
  }

  async flush(): Promise<void> {
    await this.client.flushAsync();
  }

  async onModuleDestroy(): Promise<void> {
    await this.flush();
  }
}
