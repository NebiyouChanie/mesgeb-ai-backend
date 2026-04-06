import { LangchainService } from '../../../shared/llm/langchain.service';
import { HumanMessage, AIMessage, SystemMessage, BaseMessage } from '@langchain/core/messages';
import { AgentState, AnswerSource } from '../state';
import { GENERATE_SYSTEM_PROMPT, buildGenerateUserMessage } from '../prompts';
import type { LangfuseService, LangfuseTrace } from '../../../shared/langfuse/langfuse.service';

/**
 * Generates the final answer using the retrieved chunks as context.
 * Includes conversation history for multi-turn awareness.
 */
export function createGenerateNode(langchainService: LangchainService) {
  return async (state: AgentState): Promise<Partial<AgentState>> => {
    const llm = langchainService.getDefaultModel();

    // Build prior conversation turns as LangChain messages
    const historyMessages: BaseMessage[] = state.history.map((msg) =>
      msg.role === 'human'
        ? new HumanMessage(msg.content)
        : new AIMessage(msg.content),
    );

    const userMessage = buildGenerateUserMessage(
      state.question,
      state.retrievedChunks,
    );

    const response = await llm.invoke([
      new SystemMessage(GENERATE_SYSTEM_PROMPT),
      ...historyMessages,
      new HumanMessage(userMessage),
    ] as BaseMessage[]);

    const answer = response.content.toString();

    const sources: AnswerSource[] = state.retrievedChunks.map((chunk) => ({
      filename:   chunk.filename,
      pageNumber: chunk.pageNumber,
      excerpt:    chunk.content.slice(0, 200) + (chunk.content.length > 200 ? '...' : ''),
    }));

    return { answer, sources };
  };
}



export function createGenerateNodeStreaming(
  langchainService: LangchainService,
  langfuseService?: LangfuseService,
  trace?: LangfuseTrace,
) {
  return async function* (state: AgentState): AsyncGenerator<string> {
    const llm = langchainService.getDefaultModel();

    const historyMessages: BaseMessage[] = state.history.map(msg =>
      msg.role === 'human' ? new HumanMessage(msg.content) : new AIMessage(msg.content),
    );

    const callbacks = langfuseService && trace
      ? [langfuseService.getCallbackHandler(trace, 'generate')]
      : [];

    const stream = await llm.stream(
      [
        new SystemMessage(GENERATE_SYSTEM_PROMPT),
        ...historyMessages,
        new HumanMessage(buildGenerateUserMessage(state.question, state.retrievedChunks)),
      ] as BaseMessage[],
      callbacks.length ? { callbacks } : undefined,
    );

    for await (const chunk of stream) {
      yield chunk.content.toString();
    }
  };
}