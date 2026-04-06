import { Injectable, Logger, OnModuleInit, NotFoundException } from '@nestjs/common';
import { MessageEvent } from '@nestjs/common';
import { Subject, Observable } from 'rxjs';
import { LangchainService } from '../shared/llm/langchain.service';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { AppConfigService } from '../config/config.service';
import { DocumentService } from '../documents/document.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import { LangfuseService, LangfuseTrace } from '../shared/langfuse/langfuse.service';
import type { AuthInfo } from '../auth/auth.types';
import { buildAgentGraph } from './graph/graph';
import { AgentState, AnswerSource } from './graph/state';
import { createEmbedNode } from './graph/nodes/embed.node';
import { createRetrieveNode } from './graph/nodes/retrieve.node';
import { createRerankNode } from './graph/nodes/rerank.node';
import { createGradeNode } from './graph/nodes/grade.node';
import { createGenerateNodeStreaming } from './graph/nodes/generate.node';
import { RerankerService } from '../shared/reranker/reranker.service';

export interface ChatResult {
  answer: string;
  sources: AnswerSource[];
  sessionId: string;
}

@Injectable()
export class AgentService implements OnModuleInit {
  private readonly logger = new Logger(AgentService.name);
  private graph: ReturnType<typeof buildAgentGraph>;
  private readonly streams = new Map<string, Subject<MessageEvent>>();

  constructor(
    private readonly langchainService: LangchainService,
    private readonly embeddingService: EmbeddingService,
    private readonly weaviateService: WeaviateService,
    private readonly config: AppConfigService,
    private readonly documentService: DocumentService,
    private readonly historyService: ChatHistoryService,
    private readonly rerankerService: RerankerService,
    private readonly langfuseService: LangfuseService,
  ) {}

  onModuleInit(): void {
    this.graph = buildAgentGraph(
      this.langchainService,
      this.embeddingService,
      this.weaviateService,
      this.config,
      this.rerankerService,
    );
    this.logger.log('RAG agent graph compiled and ready');
  }

  async chat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<ChatResult> {
    this.logger.log(`Processing question: "${question}" for user: ${auth.userId}`);

    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const history = await this.historyService.getRecentMessages(resolvedSessionId);
    const isNewSession = history.length === 0;
    const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role);

    const initialState: AgentState = {
      question,
      questionVector: [],
      history: history.map((m) => ({ role: m.role, content: m.content })),
      retrievedChunks: [],
      chunksAreRelevant: false,
      answer: '',
      sources: [],
      retryCount: 0,
      allowedFileIds,
      docId,
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const finalState = (await this.graph.invoke(initialState as any)) as unknown as AgentState;

    // Persist this exchange
    await this.historyService.saveMessage(resolvedSessionId, 'human', question);
    if (isNewSession) {
      await this.historyService.setSessionTitle(resolvedSessionId, question.slice(0, 60));
    }
    await this.historyService.saveMessage(resolvedSessionId, 'ai', finalState.answer, finalState.sources);

    this.logger.log(
      `Answer generated. Sources: ${finalState.sources.length}. ` +
      `Relevant: ${finalState.chunksAreRelevant}`,
    );

    return {
      answer:   finalState.answer,
      sources:  finalState.sources,
      sessionId: resolvedSessionId,
    };
  }

  async startChat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<string> {
    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);

    const subject = new Subject<MessageEvent>();
    this.streams.set(resolvedSessionId, subject);

    const existingHistory = await this.historyService.getRecentMessages(resolvedSessionId, 1);
    const isNewSession = existingHistory.length === 0;

    await this.historyService.saveMessage(resolvedSessionId, 'human', question);

    // Create a Langfuse trace for this chat turn
    const trace = this.langfuseService.createTrace(resolvedSessionId, question, auth.userId);

    // Fire and forget — runs in background while SSE stream is open
    this.runGeneration(question, auth, resolvedSessionId, docId, subject, isNewSession, trace);

    return resolvedSessionId;
  }

  getStream(sessionId: string, _userId: string): Observable<MessageEvent> {
    const subject = this.streams.get(sessionId);
    if (!subject) throw new NotFoundException('No active stream for this session');
    return subject.asObservable();
  }

  private async runGeneration(
    question: string,
    auth: AuthInfo,
    sessionId: string,
    docId: string | undefined,
    subject: Subject<MessageEvent>,
    isNewSession = false,
    trace?: LangfuseTrace,
  ): Promise<void> {
    try {
      subject.next({ data: JSON.stringify({ type: 'start' }) });

      const state = await this.runPipelineToGenerate(question, auth, sessionId, docId, trace);

      let fullAnswer = '';
      const generator = createGenerateNodeStreaming(this.langchainService, this.langfuseService, trace);

      for await (const token of generator(state)) {
        fullAnswer += token;
        subject.next({ data: JSON.stringify({ type: 'delta', content: token }) });
      }

      subject.next({ data: JSON.stringify({ type: 'sources', data: state.retrievedChunks }) });
      subject.next({ data: JSON.stringify({ type: 'end' }) });

      await this.historyService.saveMessage(sessionId, 'ai', fullAnswer, state.retrievedChunks, trace?.id);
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

  private async runPipelineToGenerate(
    question: string,
    auth: AuthInfo,
    sessionId: string,
    docId?: string,
    trace?: LangfuseTrace,
  ): Promise<AgentState> {
    const history = await this.historyService.getRecentMessages(sessionId);
    const allowedFileIds = await this.documentService.getAccessibleFileIds(auth.role);

    let state: AgentState = {
      question,
      questionVector: [],
      history: history.map((m) => ({ role: m.role, content: m.content })),
      retrievedChunks: [],
      chunksAreRelevant: false,
      answer: '',
      sources: [],
      retryCount: 0,
      allowedFileIds,
      docId,
    };

    const embedNode    = createEmbedNode(this.embeddingService);
    const retrieveNode = createRetrieveNode(this.weaviateService, this.config);
    const rerankNode   = createRerankNode(this.rerankerService);
    const gradeNode    = createGradeNode(this.langchainService, this.langfuseService, trace);

    state = { ...state, ...(await embedNode(state)) };
    state = { ...state, ...(await retrieveNode(state)) };
    state = { ...state, ...(await rerankNode(state)) };
    state = { ...state, ...(await gradeNode(state)) };

    return state;
  }
}
