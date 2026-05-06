import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { MessageEvent } from '@nestjs/common';
import { Subject, Observable } from 'rxjs';
import { AIMessage, HumanMessage, BaseMessage } from '@langchain/core/messages';

import { AppConfigService } from '../config/config.service';
import { DocumentService } from '../documents/document.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import { LangfuseService, LangfuseTrace } from '../shared/langfuse/langfuse.service';
import type { AuthInfo } from '../auth/auth.types';
import { AgentGraphBuilder } from './graph/graph';
import { AgentState, AnswerSource, AgentConfigurable } from './graph/state';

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
    private readonly langfuseService: LangfuseService,
  ) {}

  async chat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<ChatResult> {
    this.logger.log(`Processing question: "${question}" for user: ${auth.userId}`);

    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const history = await this.historyService.getRecentMessages(resolvedSessionId);
    const isNewSession = history.length === 0;
    const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role);

    const historyMessages = this.toBaseMessages(history);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const configurable: AgentConfigurable & Record<string, any> = {
      thread_id: resolvedSessionId,
      allowedFileIds,
      docId,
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
    await this.historyService.saveMessage(resolvedSessionId, 'ai', answer, finalState.sources);

    this.logger.log(`Answer generated. Sources: ${finalState.sources.length}`);

    return {
      answer,
      sources: finalState.sources,
      sessionId: resolvedSessionId,
    };
  }

  async startChat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<string> {
    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);

    // Load history before creating the subject so runGeneration receives a clean snapshot
    // (the current question has NOT been saved yet, so it won't appear in history)
    const history = await this.historyService.getRecentMessages(resolvedSessionId);
    const isNewSession = history.length === 0;

    const subject = new Subject<MessageEvent>();
    this.streams.set(resolvedSessionId, subject);

    const trace = this.langfuseService.createTrace(resolvedSessionId, question, auth.userId);

    // Fire and forget — SSE stream is open while this runs in background
    this.runGeneration(question, auth, resolvedSessionId, history, docId, subject, isNewSession, trace);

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
    chatHistory: { role: string; content: string }[],
    docId: string | undefined,
    subject: Subject<MessageEvent>,
    isNewSession: boolean,
    trace?: LangfuseTrace,
  ): Promise<void> {
    try {
      subject.next({ data: JSON.stringify({ type: 'start' }) });

      const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role);
      const historyMessages = this.toBaseMessages(chatHistory);

      let fullAnswer = '';
      const writer = (token: string) => {
        fullAnswer += token;
        subject.next({ data: JSON.stringify({ type: 'delta', content: token }) });
      };

      // AgentConfigurable + writer — generalist node reads writer from configurable
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const configurable: AgentConfigurable & Record<string, any> = {
        thread_id: sessionId,
        allowedFileIds,
        docId,
        writer,
      };

      const finalState: AgentState = await this.graphBuilder.getGraph().invoke(
        { messages: [...historyMessages, new HumanMessage(question)] },
        { configurable, recursionLimit: 25 },
      );

      subject.next({ data: JSON.stringify({ type: 'sources', data: finalState.sources }) });
      if (finalState.charts.length > 0) {
        subject.next({ data: JSON.stringify({ type: 'charts', data: finalState.charts }) });
      }
      subject.next({ data: JSON.stringify({ type: 'end' }) });

      await this.historyService.saveMessage(sessionId, 'human', question);
      await this.historyService.saveMessage(sessionId, 'ai', fullAnswer, finalState.sources, trace?.id);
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
   * Converts chat history rows (from the DB) to LangChain BaseMessages.
   * Roles other than 'human' are treated as AI messages.
   */
  private toBaseMessages(history: { role: string; content: string }[]): BaseMessage[] {
    return history.flatMap((m): BaseMessage[] =>
      m.role === 'human'
        ? [new HumanMessage(m.content)]
        : [new AIMessage(m.content)],
    );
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
