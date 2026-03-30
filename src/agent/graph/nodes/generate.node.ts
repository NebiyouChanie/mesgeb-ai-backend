import { LangchainService } from '../../../shared/llm/langchain.service';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { AgentState, AnswerSource } from '../state';
import { GENERATE_SYSTEM_PROMPT, buildGenerateUserMessage } from '../prompts';

/**
 * Generates the final answer using the retrieved chunks as context.
 * This is the core RAG generation step.
 */
export function createGenerateNode(langchainService: LangchainService) {
  return async (state: AgentState): Promise<Partial<AgentState>> => {
    const llm = langchainService.getDefaultModel();

    const userMessage = buildGenerateUserMessage(
      state.question,
      state.retrievedChunks,
    );

    const response = await llm.invoke([
      new SystemMessage(GENERATE_SYSTEM_PROMPT),
      new HumanMessage(userMessage),
    ]);

    const answer = response.content.toString();

    // Build source references from the chunks that were used
    const sources: AnswerSource[] = state.retrievedChunks.map((chunk) => ({
      filename:   chunk.filename,
      pageNumber: chunk.pageNumber,
      excerpt:    chunk.content.slice(0, 200) + (chunk.content.length > 200 ? '...' : ''),
    }));

    return { answer, sources };
  };
}
