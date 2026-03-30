import { LangchainService } from '../../../shared/llm/langchain.service';
import { ModelIdentifier } from '../../../shared/llm/model.types';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { AgentState } from '../state';
import { GRADE_PROMPT } from '../prompts';

/**
 * Grades whether the retrieved chunks are relevant to the question.
 * If not relevant and we haven't retried yet, triggers a retry.
 *
 * Uses a cheap/fast model for this since it's a binary decision.
 */
export function createGradeNode(langchainService: LangchainService) {
  return async (state: AgentState): Promise<Partial<AgentState>> => {
    if (state.retrievedChunks.length === 0) {
      return { chunksAreRelevant: false };
    }

    const chunksText = state.retrievedChunks
      .map((c) => c.content)
      .join('\n\n---\n\n');

    const llm = langchainService.getDefaultModel();

    const response = await llm.invoke([
      new SystemMessage(GRADE_PROMPT),
      new HumanMessage(
        `Question: ${state.question}\n\nRetrieved chunks:\n${chunksText}`,
      ),
    ]);

    const verdict = response.content.toString().trim().toLowerCase();
    const chunksAreRelevant = verdict.includes('relevant') && !verdict.includes('not_relevant');

    return { chunksAreRelevant };
  };
}