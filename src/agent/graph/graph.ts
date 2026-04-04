import { StateGraph, END, START } from '@langchain/langgraph';
import { AgentState } from './state';
import { createEmbedNode } from './nodes/embed.node';
import { createRetrieveNode } from './nodes/retrieve.node';
import { createGradeNode } from './nodes/grade.node';
import { createGenerateNode } from './nodes/generate.node';
import { LangchainService } from '../../shared/llm/langchain.service';
import { EmbeddingService } from '../../shared/llm/embedding.service';
import { WeaviateService } from '../../vectorstore/weaviate.service';
import { AppConfigService } from '../../config/config.service';
import { createRerankNode } from './nodes/rerank.node';
import { RerankerService } from '../../shared/reranker/reranker.service';

/**
 * Builds and compiles the RAG agent graph.
 *
 * Graph flow:  embed → retrieve → rerank → grade → generate → END
 */
export function buildAgentGraph(
  langchainService: LangchainService,
  embeddingService: EmbeddingService,
  weaviateService: WeaviateService,
  config: AppConfigService,
  rerankerService: RerankerService,
) {
  // Chain addNode calls so TypeScript accumulates node names in N,
  // allowing addEdge / addConditionalEdges to accept those names.
  const graph = new StateGraph<AgentState>({
    channels: {
      question:          { value: (x, y) => y ?? x, default: () => '' },
      questionVector:    { value: (x, y) => y ?? x, default: () => [] },
      history:           { value: (x, y) => y ?? x, default: () => [] },
      retrievedChunks:   { value: (x, y) => y ?? x, default: () => [] },
      chunksAreRelevant: { value: (x, y) => y ?? x, default: () => false },
      answer:            { value: (x, y) => y ?? x, default: () => '' },
      sources:           { value: (x, y) => y ?? x, default: () => [] },
      retryCount:        { value: (x, y) => y ?? x, default: () => 0 },
      allowedFileIds:    { value: (x, y) => y ?? x, default: () => [] },
      docId:             { value: (x, y) => y ?? x, default: () => undefined },
    },
  })
    .addNode('embed',    createEmbedNode(embeddingService))
    .addNode('retrieve', createRetrieveNode(weaviateService, config))
    .addNode('rerank',   createRerankNode(rerankerService))  // no-op when COHERE_ENABLED != true
    .addNode('grade',    createGradeNode(langchainService))
    .addNode('generate', createGenerateNode(langchainService));

  // Entry point (START replaces the deprecated setEntryPoint)
  graph.addEdge(START, 'embed');

  // Linear edges
  graph.addEdge('embed',    'retrieve');
  graph.addEdge('retrieve', 'rerank');
  graph.addEdge('rerank',   'grade');
  graph.addEdge('grade',    'generate');
  graph.addEdge('generate', END);

  return graph.compile();
}
