import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { LangchainService } from '../shared/llm/langchain.service';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { AppConfigService } from '../config/config.service';
import { DocumentAccessService } from '../documents/document-access.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import type { AuthInfo } from '../auth/auth.types';
import { buildAgentGraph } from './graph/graph';
import { AgentState, AnswerSource } from './graph/state';

export interface ChatResult {
  answer: string;
  sources: AnswerSource[];
  sessionId: string;
}

@Injectable()
export class AgentService implements OnModuleInit {
  private readonly logger = new Logger(AgentService.name);
  private graph: ReturnType<typeof buildAgentGraph>;

  constructor(
    private readonly langchainService: LangchainService,
    private readonly embeddingService: EmbeddingService,
    private readonly weaviateService: WeaviateService,
    private readonly config: AppConfigService,
    private readonly documentAccess: DocumentAccessService,
    private readonly historyService: ChatHistoryService,
  ) {}

  onModuleInit(): void {
    this.graph = buildAgentGraph(
      this.langchainService,
      this.embeddingService,
      this.weaviateService,
      this.config,
    );
    this.logger.log('RAG agent graph compiled and ready');
  }

  async chat(question: string, auth: AuthInfo, sessionId?: string, docId?: string): Promise<ChatResult> {
    this.logger.log(`Processing question: "${question}" for user: ${auth.userId}`);

    const resolvedSessionId = await this.historyService.getOrCreateSession(sessionId, auth);
    const history = await this.historyService.getRecentMessages(resolvedSessionId);
    const isNewSession = history.length === 0;
    const allowedFileIds = await this.documentAccess.getAccessibleFileIds(auth.role);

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
}
