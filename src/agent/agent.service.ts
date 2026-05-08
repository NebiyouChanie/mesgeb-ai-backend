import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MessageEvent } from '@nestjs/common';
import { Subject, Observable } from 'rxjs';
import { AIMessage, HumanMessage, BaseMessage } from '@langchain/core/messages';

import { AppConfigService } from '../config/config.service';
import { DocumentService } from '../documents/document.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import { ConversationSummarizerService } from '../chat/conversation-summarizer.service';
import { LangfuseService, LangfuseTrace } from '../shared/langfuse/langfuse.service';
import type { AuthInfo } from '../auth/auth.types';
import { AgentGraphBuilder } from './graph/graph';
import { AgentState, AnswerSource, ChartConfig, AgentConfigurable } from './graph/state';

export interface ChatResult {
  answer: string;
  sources: AnswerSource[];
  sessionId: string;
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);
  private readonly streams = new Map<string, Subject<MessageEvent>>();

  constructor(
    private readonly graphBuilder: AgentGraphBuilder,
    private readonly config: AppConfigService,
    private readonly documentService: DocumentService,
    private readonly historyService: ChatHistoryService,
    private readonly summarizer: ConversationSummarizerService,
    private readonly langfuseService: LangfuseService,
  ) {}

  async chat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<ChatResult> {
    this.logger.log(`Processing question: "${question}" for user: ${auth.userId}`);

    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const isNewSession = (await this.historyService.countMessages(resolvedSessionId)) === 0;
    const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role);

    const historyMessages = await this.summarizer.prepareHistory(resolvedSessionId);

    // Collect sources/charts for this turn only — finalState.sources accumulates
    // across the entire session via MemorySaver, so we use callbacks instead.
    const sourcesThisTurn: AnswerSource[] = [];
    const chartsThisTurn: ChartConfig[] = [];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const configurable: AgentConfigurable & Record<string, any> = {
      thread_id: resolvedSessionId,
      allowedFileIds,
      docId,
      onSources: (s: AnswerSource[]) => sourcesThisTurn.push(...s),
      onCharts: (c: ChartConfig[]) => chartsThisTurn.push(...c),
    };

    const finalState: AgentState = await this.graphBuilder.getGraph().invoke(
      { messages: [...historyMessages, new HumanMessage(question)] },
      { configurable, recursionLimit: 25 },
    );

    const answer = this.extractAnswer(finalState.messages);

    await this.historyService.saveMessage(resolvedSessionId, 'human', question);
    if (isNewSession) {
      await this.historyService.setSessionTitle(resolvedSessionId, question.slice(0, 60));
    }
    await this.historyService.saveMessage(resolvedSessionId, 'ai', answer, sourcesThisTurn);

    this.logger.log(`Answer generated. Sources: ${sourcesThisTurn.length}`);

    return {
      answer,
      sources: sourcesThisTurn,
      sessionId: resolvedSessionId,
    };
  }

  async startChat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<string> {
    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const isNewSession = (await this.historyService.countMessages(resolvedSessionId)) === 0;

    const subject = new Subject<MessageEvent>();
    this.streams.set(resolvedSessionId, subject);

    const trace = this.langfuseService.createTrace(resolvedSessionId, question, auth.userId);

    // Fire and forget — SSE stream is open while this runs in background
    this.runGeneration(question, auth, resolvedSessionId, docId, subject, isNewSession, trace);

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
    isNewSession: boolean,
    trace?: LangfuseTrace,
  ): Promise<void> {
    try {
      subject.next({ data: JSON.stringify({ type: 'start' }) });

      const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role);
      const historyMessages = await this.summarizer.prepareHistory(sessionId);

      let fullAnswer = '';
      const writer = (token: string) => {
        fullAnswer += token;
        subject.next({ data: JSON.stringify({ type: 'delta', content: token }) });
      };

      // Collect sources/charts for this turn only — finalState.sources accumulates
      // across the entire session via MemorySaver, so we use callbacks instead.
      const sourcesThisTurn: AnswerSource[] = [];
      const chartsThisTurn: ChartConfig[] = [];

      // AgentConfigurable + writer — generalist node reads writer from configurable
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const configurable: AgentConfigurable & Record<string, any> = {
        thread_id: sessionId,
        allowedFileIds,
        docId,
        writer,
        onSources: (s: AnswerSource[]) => sourcesThisTurn.push(...s),
        onCharts: (c: ChartConfig[]) => chartsThisTurn.push(...c),
      };

      const finalState: AgentState = await this.graphBuilder.getGraph().invoke(
        { messages: [...historyMessages, new HumanMessage(question)] },
        { configurable, recursionLimit: 25 },
      );

      subject.next({ data: JSON.stringify({ type: 'sources', data: sourcesThisTurn }) });
      if (chartsThisTurn.length > 0) {
        subject.next({ data: JSON.stringify({ type: 'charts', data: chartsThisTurn }) });
      }
      subject.next({ data: JSON.stringify({ type: 'end' }) });

      await this.historyService.saveMessage(sessionId, 'human', question);
      await this.historyService.saveMessage(sessionId, 'ai', fullAnswer, sourcesThisTurn, trace?.id);
      if (isNewSession) {
        await this.historyService.setSessionTitle(sessionId, question.slice(0, 60));
      }
    } catch (error) {
      subject.next({ data: JSON.stringify({ type: 'error', message: (error as Error).message }) });
    } finally {
      subject.complete();
      this.streams.delete(sessionId);
      await this.langfuseService.flush();
    }
  }

  /**
   * Extracts the text content from the last AIMessage in the graph's final messages.
   * Falls back to empty string if no AI message is present (error paths).
   */
  private extractAnswer(messages: BaseMessage[]): string {
    const lastAI = [...messages].reverse().find((m): m is AIMessage => m instanceof AIMessage);
    return typeof lastAI?.content === 'string' ? lastAI.content : '';
  }
}
