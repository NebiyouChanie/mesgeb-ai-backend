import { Injectable, Logger, NotFoundException, OnApplicationShutdown } from '@nestjs/common';
import { MessageEvent } from '@nestjs/common';
import { Subject, Observable } from 'rxjs';
import { AIMessage, HumanMessage, BaseMessage } from '@langchain/core/messages';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { AppConfigService } from '../config/config.service';
import { DocumentService } from '../documents/document.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import { ConversationSummarizerService } from '../chat/conversation-summarizer.service';
import { LangfuseService, LangfuseTrace } from '../shared/langfuse/langfuse.service';
import { FaithfulnessCheckerService } from '../shared/faithfulness/faithfulness-checker.service';
import { UsageTrackingService } from '../usage/usage-tracking.service';
import { UsageEventType } from '../usage/entities/usage-event.entity';
import type { AuthInfo } from '../auth/auth.types';
import { AgentGraphBuilder } from './graph/graph';
import {
  AgentState,
  AnswerSource,
  ChartConfig,
  DocumentDraft,
  AgentConfigurable,
  OrganizationContext,
  createTurnRegistry,
} from './graph/state';
import { OrganizationEntity } from '../organizations/entities/organization.entity';

export interface ChatResult {
  answer: string;
  sources: AnswerSource[];
  sessionId: string;
}

@Injectable()
export class AgentService implements OnApplicationShutdown {
  private readonly logger = new Logger(AgentService.name);
  private readonly streams = new Map<string, Subject<MessageEvent>>();

  constructor(
    private readonly graphBuilder: AgentGraphBuilder,
    private readonly config: AppConfigService,
    private readonly documentService: DocumentService,
    private readonly historyService: ChatHistoryService,
    private readonly summarizer: ConversationSummarizerService,
    private readonly langfuseService: LangfuseService,
    private readonly faithfulnessChecker: FaithfulnessCheckerService,
    private readonly usageTracking: UsageTrackingService,
    @InjectRepository(OrganizationEntity)
    private readonly orgRepo: Repository<OrganizationEntity>,
  ) {}

  onApplicationShutdown(): void {
    const count = this.streams.size;
    for (const [, subject] of this.streams) {
      subject.next({ data: JSON.stringify({ type: 'error', message: 'Server shutting down', code: 'server_error' }) });
      subject.complete();
    }
    this.streams.clear();
    if (count > 0) {
      this.logger.log(`Drained ${count} active SSE stream(s)`);
    }
  }

  async chat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<ChatResult> {
    this.logger.log(`Processing question: "${question}" for user: ${auth.userId}`);

    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const isNewSession = (await this.historyService.countMessages(resolvedSessionId)) === 0;
    const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role, auth.orgId);

    const historyMessages = await this.summarizer.prepareHistory(resolvedSessionId);

    // Collect sources/charts for this turn only — finalState.sources accumulates
    // across the entire session via MemorySaver, so we use callbacks instead.
    // sourcesThisTurn is the FULL retrieval set for this turn (used for the
    // audit log); the user-facing source list is built later from validated
    // citedChunkIds + the registry.
    const sourcesThisTurn: AnswerSource[] = [];
    const chartsThisTurn: ChartConfig[] = [];
    let draftThisTurn: DocumentDraft | null = null;

    // Per-turn citation registry — see CITATION_IMPLEMENTATION_PLAN §3.3.
    // Lives in `configurable` (request-scoped, not checkpointed) so it doesn't
    // leak across turns and isn't persisted by the checkpointer.
    const registry = createTurnRegistry();

    // Load active draft from session for refinement context
    const currentDraft = await this.historyService.getSessionDraft(resolvedSessionId) as DocumentDraft | null;

    // Load org profile for LLM context — tenant-scoped by auth.orgId
    const organizationContext = auth.orgId
      ? await this.loadOrganizationContext(auth.orgId)
      : null;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const configurable: AgentConfigurable & Record<string, any> = {
      thread_id: resolvedSessionId,
      allowedFileIds,
      docId,
      orgId: auth.orgId,
      registry,
      currentDraft,
      organizationContext,
      onSources: (s: AnswerSource[]) => sourcesThisTurn.push(...s),
      onCharts: (c: ChartConfig[]) => chartsThisTurn.push(...c),
      onDraft: (d: DocumentDraft) => { draftThisTurn = d; },
    };

    const syncTrace = this.langfuseService.createTrace(resolvedSessionId, question, auth.userId);
    const langfuseHandler = this.langfuseService.getCallbackHandler(syncTrace, 'agent-run');

    const finalState: AgentState = await this.graphBuilder.getGraph().invoke(
      { messages: [...historyMessages, new HumanMessage(question)] },
      { configurable, recursionLimit: 25, callbacks: [langfuseHandler] },
    );

    const { answer, citedSources, unverified } = this.buildResponse(
      finalState,
      registry,
      sourcesThisTurn,
      undefined,
      draftThisTurn,
    );

    // Fire-and-forget faithfulness check — does not block the response
    this.faithfulnessChecker.checkAsync(question, answer, citedSources, syncTrace?.id, auth.orgId);

    // Persist draft on session row if one was produced this turn
    if (draftThisTurn) {
      await this.historyService.updateSessionDraft(resolvedSessionId, draftThisTurn);
    }

    await this.historyService.saveMessage(resolvedSessionId, 'human', question);
    if (isNewSession) {
      await this.historyService.setSessionTitle(resolvedSessionId, question.slice(0, 60));
    }
    await this.historyService.saveMessage(
      resolvedSessionId,
      'ai',
      answer,
      citedSources,
      undefined,
      { unverified, documentDraft: draftThisTurn },
    );

    this.trackChatUsage(auth, resolvedSessionId, finalState.messages);

    await this.langfuseService.flush();

    this.logger.log(
      `Answer generated. Cited sources: ${citedSources.length} (unverified=${unverified}, retrieved=${sourcesThisTurn.length})`,
    );

    return {
      answer,
      sources: citedSources,
      sessionId: resolvedSessionId,
    };
  }

  async startChat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<string> {
    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const isNewSession = (await this.historyService.countMessages(resolvedSessionId)) === 0;

    if (isNewSession) {
      await this.historyService.setSessionTitle(resolvedSessionId, question.slice(0, 60));
    }

    // Persist the human message immediately so it's never lost — even if the
    // user stops before streaming begins or the generation crashes.
    await this.historyService.saveMessage(resolvedSessionId, 'human', question);

    // If there's already a running generation for this session (user sent a
    // new message before the previous one finished), close the old stream so
    // the old runGeneration's finally block becomes a no-op.
    const existingSubject = this.streams.get(resolvedSessionId);
    if (existingSubject && !existingSubject.closed) {
      existingSubject.next({
        data: JSON.stringify({ type: 'end' }),
      });
      existingSubject.complete();
    }

    const subject = new Subject<MessageEvent>();
    this.streams.set(resolvedSessionId, subject);

    const trace = this.langfuseService.createTrace(resolvedSessionId, question, auth.userId);

    // Fire and forget — SSE stream is open while this runs in background.
    // .catch() prevents unhandled promise rejections from crashing the process
    // if an error escapes runGeneration's internal try/catch (e.g. LangGraph
    // pregel tasks throwing asynchronously).
    this.runGeneration(question, auth, resolvedSessionId, docId, subject, trace)
      .catch((err) => {
        this.logger.error(
          `Uncaught runGeneration error: ${(err as Error).message}`,
          (err as Error).stack,
        );
        if (!subject.closed) {
          subject.next({
            data: JSON.stringify({ type: 'error', message: 'An unexpected error occurred', code: 'server_error' }),
          });
          subject.complete();
        }
      });

    return resolvedSessionId;
  }

  getStream(sessionId: string, _userId: string): Observable<MessageEvent> {
    const subject = this.streams.get(sessionId);
    if (!subject) throw new NotFoundException('No active stream for this session');
    return subject.asObservable();
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  private async runGeneration(
    question: string,
    auth: AuthInfo,
    sessionId: string,
    docId: string | undefined,
    subject: Subject<MessageEvent>,
    trace?: LangfuseTrace,
  ): Promise<void> {
    // Send heartbeat every 15s so the client can detect connection drops.
    // Without this, a WiFi disconnect is invisible until the OS TCP timeout
    // fires (often 2+ minutes).
    const heartbeat = setInterval(() => {
      if (!subject.closed) {
        subject.next({ data: JSON.stringify({ type: 'heartbeat' }) });
      }
    }, 15_000);

    // Hoisted above try so the catch block can read partial streamed text.
    let streamedAnswer = '';

    try {
      if (!subject.closed) {
        subject.next({ data: JSON.stringify({ type: 'start' }) });
      }

      const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role, auth.orgId);
      const historyMessages = await this.summarizer.prepareHistory(sessionId);

      const writer = (token: string) => {
        streamedAnswer += token;
        if (!subject.closed) {
          subject.next({ data: JSON.stringify({ type: 'delta', content: token }) });
        }
      };

      // sourcesThisTurn = full retrieval set for the audit log.
      // citedSources (built after invoke) = validated subset shown to the user.
      const sourcesThisTurn: AnswerSource[] = [];
      const chartsThisTurn: ChartConfig[] = [];
      let draftThisTurn: DocumentDraft | null = null;

      // Fresh per-turn citation registry — see CITATION_IMPLEMENTATION_PLAN §3.3.
      const registry = createTurnRegistry();

      // Load active draft from session for refinement context
      const currentDraft = await this.historyService.getSessionDraft(sessionId) as DocumentDraft | null;

      // Load org profile for LLM context — tenant-scoped by auth.orgId
      const organizationContext = auth.orgId
        ? await this.loadOrganizationContext(auth.orgId)
        : null;

      // AgentConfigurable + writer — generalist node reads writer from configurable
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const configurable: AgentConfigurable & Record<string, any> = {
        thread_id: sessionId,
        allowedFileIds,
        docId,
        orgId: auth.orgId,
        registry,
        currentDraft,
        organizationContext,
        writer,
        onSources: (s: AnswerSource[]) => sourcesThisTurn.push(...s),
        onCharts: (c: ChartConfig[]) => chartsThisTurn.push(...c),
        onDraft: (d: DocumentDraft) => { draftThisTurn = d; },
      };

      const langfuseHandler = trace
        ? this.langfuseService.getCallbackHandler(trace, 'agent-run')
        : undefined;

      const finalState: AgentState = await this.graphBuilder.getGraph().invoke(
        { messages: [...historyMessages, new HumanMessage(question)] },
        { configurable, recursionLimit: 25, callbacks: langfuseHandler ? [langfuseHandler] : [] },
      );

      const { answer, citedSources, unverified } = this.buildResponse(
        finalState,
        registry,
        sourcesThisTurn,
        streamedAnswer,
        draftThisTurn,
      );

      // Fire-and-forget faithfulness check — does not block the stream
      this.faithfulnessChecker.checkAsync(question, answer, citedSources, trace?.id, auth.orgId);

      if (!subject.closed) {
        subject.next({
          data: JSON.stringify({ type: 'sources', data: citedSources, unverified }),
        });
        if (chartsThisTurn.length > 0) {
          subject.next({ data: JSON.stringify({ type: 'charts', data: chartsThisTurn }) });
        }
        if (draftThisTurn) {
          subject.next({ data: JSON.stringify({ type: 'document_draft', data: draftThisTurn }) });
        }
        subject.next({ data: JSON.stringify({ type: 'end' }) });
      }

      // If the subject was closed (superseded by a newer startChat), skip
      // persisting — the new generation owns this session now.
      if (subject.closed) {
        this.logger.warn(`Generation for session ${sessionId} completed but was superseded — skipping save`);
      } else {
        // Persist draft on session row if one was produced this turn
        if (draftThisTurn) {
          await this.historyService.updateSessionDraft(sessionId, draftThisTurn);
        }

        await this.historyService.saveMessage(
          sessionId,
          'ai',
          answer,
          citedSources,
          trace?.id,
          { unverified, documentDraft: draftThisTurn },
        );

        this.trackChatUsage(auth, sessionId, finalState.messages);
      }

      this.logger.log(
        `Stream complete. Cited sources: ${citedSources.length} (unverified=${unverified}, retrieved=${sourcesThisTurn.length})`,
      );
    } catch (error) {
      this.logger.error(
        `Generation failed for session ${sessionId}: ${(error as Error).message}`,
        (error as Error).stack,
      );
      if (!subject.closed) {
        subject.next({
          data: JSON.stringify({ type: 'error', message: 'An error occurred while generating this response', code: 'server_error' }),
        });
      }

      // Only persist the error if this generation still owns the session.
      // If superseded by a newer startChat, skip to avoid interleaving.
      if (!subject.closed) {
        try {
          await this.historyService.saveMessage(
            sessionId, 'ai', streamedAnswer,
            undefined, undefined, { error: true },
          );
        } catch (saveErr) {
          this.logger.error(
            `Failed to persist error turn: ${(saveErr as Error).message}`,
          );
        }
      }
    } finally {
      clearInterval(heartbeat);
      if (!subject.closed) subject.complete();
      // Only remove from map if this subject is still the current one.
      // A newer startChat call may have already replaced it.
      if (this.streams.get(sessionId) === subject) {
        this.streams.delete(sessionId);
      }
      await this.langfuseService.flush();
    }
  }

  /**
   * Builds the user-facing response from the final graph state.
   *
   * Three cases:
   *
   * 1. `final_answer` was called and registered some valid citations:
   *    answer = finalState.finalAnswer, citedSources = registry-resolved chunks
   *    in cite-order, unverified = false.
   *
   * 2. `final_answer` was called but every citation was invalid (model
   *    hallucinated all chunk_ids), or the model passed an empty citations
   *    array: same as above but citedSources is empty and unverified = true
   *    UNLESS a document draft was produced this turn (draft responses are
   *    self-certifying — the answer IS the draft itself).
   *
   * 3. `final_answer` was NOT called (legacy/error path): answer falls back
   *    to the last AIMessage text (or the streamed answer for SSE), and
   *    citedSources is empty so unverified = true.
   *
   * `streamedAnswer` is only relevant for case 3 in the streaming code path —
   * the synchronous `chat()` path passes undefined.
   */
  private buildResponse(
    finalState: AgentState,
    registry: ReturnType<typeof createTurnRegistry>,
    retrievedThisTurn: AnswerSource[],
    streamedAnswer?: string,
    draftThisTurn?: DocumentDraft | null,
  ): { answer: string; citedSources: AnswerSource[]; unverified: boolean } {
    const citedChunkIds = finalState.citedChunkIds ?? [];

    this.logger.debug(
      `[SOURCE_TRACE] ── buildResponse ────────────────────────────────────────`,
    );
    this.logger.debug(
      `[SOURCE_TRACE] citedChunkIds from state: ${citedChunkIds.length} id(s) | registry size: ${registry.order.length} | retrievedThisTurn: ${retrievedThisTurn.length}`,
    );
    citedChunkIds.forEach((id, i) => {
      const s = registry.byId.get(id);
      if (s) {
        this.logger.log(
          `[SOURCE_TRACE]   cited[${i}] chunkId=${id} → file="${s.filename}" page=${s.pageNumber} docId=${s.documentId}`,
        );
      } else {
        this.logger.debug(`[SOURCE_TRACE]   cited[${i}] chunkId=${id} → NOT FOUND in registry`);
      }
    });

    const citedSources: AnswerSource[] = citedChunkIds
      .map((id) => registry.byId.get(id))
      .filter((s): s is AnswerSource => !!s);

    // Authoritative answer: prefer the validated final_answer.answer when set.
    // Fall back to streamed text (SSE legacy path), then to the last AIMessage.
    const answer =
      finalState.finalAnswer ||
      (streamedAnswer && streamedAnswer.length > 0
        ? streamedAnswer
        : this.extractAnswer(finalState.messages));

    // unverified is true when:
    // - the FinalAnswerTool flagged it (all citations were unknown, or empty), AND
    // - no document draft was produced this turn (drafted content is
    //   self-certifying — the answer IS the generated document).
    // - final_answer was never called at all (citedSources empty + state default).
    // - documents were actually searched this turn (registry has chunks).
    // If no documents were searched at all (e.g. "who are you", "hello"),
    // the model answered from its own knowledge — not unverified.
    // Either way the contract is: no chips on screen unless we can vouch for them.
    const unverified = draftThisTurn
      ? false
      : (finalState.unverified ?? false) || (citedSources.length === 0 && registry.order.length > 0);

    if (unverified && retrievedThisTurn.length > 0 && citedSources.length === 0) {
      this.logger.warn(
        `Answer flagged unverified despite ${retrievedThisTurn.length} retrieved chunk(s) — model failed to cite via final_answer`,
      );
    }

    this.logger.debug(
      `[SOURCE_TRACE] → citedSources sent to client: ${citedSources.length} source(s) unverified=${unverified}`,
    );
    citedSources.forEach((s, i) => {
      this.logger.log(
        `[SOURCE_TRACE]   finalSource[${i}] chunkId=${s.chunkId} file="${s.filename}" page=${s.pageNumber} docId=${s.documentId} excerpt="${s.excerpt.slice(0, 60).replace(/\n/g, ' ')}..."`,
      );
    });
    this.logger.debug(`[SOURCE_TRACE] ── buildResponse END ──────────────────────────────────`);

    return { answer, citedSources, unverified };
  }

  /**
   * Extracts the text content from the last AIMessage in the graph's final messages.
   * Used as a fallback for the legacy path where the LLM did not call final_answer.
   */
  private extractAnswer(messages: BaseMessage[]): string {
    const lastAI = [...messages].reverse().find((m): m is AIMessage => m instanceof AIMessage);
    return typeof lastAI?.content === 'string' ? lastAI.content : '';
  }

  /**
   * Loads the requesting tenant's organization profile for LLM context injection.
   *
   * Tenant isolation is guaranteed by the JWT auth layer: `auth.orgId` is the
   * Clerk org ID from the verified token. We query the DB row by `clerkOrgId`,
   * which is a unique column. No code path can cross tenant boundaries.
   */
  private async loadOrganizationContext(clerkOrgId: string): Promise<OrganizationContext | null> {
    try {
      const org = await this.orgRepo.findOne({
        where: { clerkOrgId },
        select: {
          nameAmharic: true,
          nameEnglish: true,
          description: true,
          profileAddress: true,
        },
      });
      if (!org) {
        this.logger.warn(`Organization not found for clerkOrgId=${clerkOrgId}`);
        return null;
      }
      return {
        nameAmharic: org.nameAmharic,
        nameEnglish: org.nameEnglish,
        description: org.description,
        profileAddress: org.profileAddress,
      };
    } catch (error) {
      this.logger.error(`Failed to load org context: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * Sums usage_metadata across all AI messages in the final state.
   * The graph may invoke the generalist node multiple times in a single turn
   * (tool-call loops), so we aggregate across all AI messages.
   */
  private extractTotalUsage(messages: BaseMessage[]): {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  } {
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;

    for (const msg of messages) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const usage = (msg as any).usage_metadata;
      if (usage) {
        inputTokens += usage.input_tokens ?? 0;
        outputTokens += usage.output_tokens ?? 0;
        totalTokens += usage.total_tokens ?? 0;
      }
    }

    return { inputTokens, outputTokens, totalTokens };
  }

  /** Fire-and-forget usage tracking for a chat interaction. */
  private trackChatUsage(
    auth: AuthInfo,
    sessionId: string,
    messages: BaseMessage[],
  ): void {
    if (!auth.orgId) return;
    const usage = this.extractTotalUsage(messages);
    // Credit was already atomically reserved by UsageLimitGuard,
    // so creditsConsumed is 0 here — we only record token/cost details.
    this.usageTracking.trackUsage({
      orgId: auth.orgId,
      userId: auth.userId,
      eventType: UsageEventType.CHAT,
      creditsConsumed: 0,
      inputTokens: usage.inputTokens || null,
      outputTokens: usage.outputTokens || null,
      totalTokens: usage.totalTokens || null,
      model: this.config.llmModel,
      sessionId,
    });
  }
}
