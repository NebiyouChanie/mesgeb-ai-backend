import { EmbeddingService } from '../../../shared/llm/embedding.service';
import { AgentState } from '../state';

/**
 * Embeds the user's question into a vector.
 * This vector will be used to search Weaviate.
 */
export function createEmbedNode(embeddingService: EmbeddingService) {
  return async (state: AgentState): Promise<Partial<AgentState>> => {
    const questionVector = await embeddingService.embedText(state.question);
    return { questionVector };
  };
}
