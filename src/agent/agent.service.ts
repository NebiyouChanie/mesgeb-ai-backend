import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { LangchainService } from '../shared/llm/langchain.service';
import { EmbeddingService } from '../shared/llm/embedding.service';
import { WeaviateService } from '../vectorstore/weaviate.service';
import { AppConfigService } from '../config/config.service';
import { buildAgentGraph } from './graph/graph';
import { AgentState, AnswerSource } from './graph/state';

export interface ChatResult {
  answer: string;
  sources: AnswerSource[];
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

  async chat(question: string, docId?: string): Promise<ChatResult> {
    this.logger.log(`Processing question: "${question}"`);

    const initialState: AgentState = {
      question,
      questionVector: [],
      retrievedChunks: [],
      chunksAreRelevant: false,
      answer: '',
      sources: [],
      retryCount: 0,
      docId,
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const finalState = (await this.graph.invoke(initialState as any)) as unknown as AgentState;

    this.logger.log(
      `Answer generated. Sources: ${finalState.sources.length}. ` +
      `Relevant: ${finalState.chunksAreRelevant}`,
    );

    return {
      answer:  finalState.answer,
      sources: finalState.sources,
    };
  }
}
