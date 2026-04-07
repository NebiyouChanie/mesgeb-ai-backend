import { WeaviateService } from '../../../vectorstore/weaviate.service';
import { AppConfigService } from '../../../config/config.service';
import { AgentState, RetrievedChunk } from '../state';

/**
 * Searches Weaviate using the question vector.
 * Returns the top-K most similar chunks.
 */
export function createRetrieveNode(
  weaviateService: WeaviateService,
  config: AppConfigService,
) {
  return async (state: AgentState): Promise<Partial<AgentState>> => {
    const results = await weaviateService.search(
      state.question,
      state.questionVector,
      config.topKRetrieval,
      state.allowedFileIds,
      state.docId,
    );

    const minScore = config.minChunkScore;

    const retrievedChunks: RetrievedChunk[] = results
      .map((r) => ({
        content:    r.chunk.content,
        filename:   r.chunk.filename,
        pageNumber: r.chunk.pageNumber,
        score:      r.score,
      }))
      .filter((c) => c.score >= minScore);

    return { retrievedChunks };
  };
}