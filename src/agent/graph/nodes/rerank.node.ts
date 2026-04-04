import { AgentState } from '../state';
import { RerankerService } from '../../../shared/reranker/reranker.service';

export function createRerankNode(rerankerService: RerankerService) {
  return async (state: AgentState): Promise<Partial<AgentState>> => {
    if (state.retrievedChunks.length === 0) return {};
    const reranked = await rerankerService.rerank(state.question, state.retrievedChunks);
    return { retrievedChunks: reranked };
  };
}
