import {
  AIMessage,
  AIMessageChunk,
  BaseMessage,
  SystemMessage,
} from '@langchain/core/messages';
import { RunnableConfig } from '@langchain/core/runnables';
import { Injectable, Logger } from '@nestjs/common';

import { LangchainService } from '../../../shared/llm/langchain.service';
import { GENERALIST_SYSTEM_PROMPT } from '../prompts';
import { SearchDocumentsTool } from '../tools/search-documents.tool';
import { GenerateReportTool } from '../tools/generate-report.tool';
import { FindDocumentTool } from '../tools/find-document.tool';
import { PlotChartTool } from '../tools/plot-chart.tool';
import { AgentState } from '../state';

@Injectable()
export class GeneralistNode {
  private readonly logger = new Logger(GeneralistNode.name);

  constructor(
    private readonly langchainService: LangchainService,
    private readonly searchDocumentsTool: SearchDocumentsTool,
    private readonly generateReportTool: GenerateReportTool,
    private readonly findDocumentTool: FindDocumentTool,
    private readonly plotChartTool: PlotChartTool,
  ) {}

  /**
   * The generalist node — the core LLM call in the agentic loop.
   *
   * Receives the full message history, calls the LLM with all tools bound,
   * and returns the response. If the LLM decided to call tools, the response
   * will contain tool_calls and the router will send execution to the tool
   * execution node. If not, the response is the final answer and the router
   * will END the graph.
   *
   * Tokens are streamed to `config.configurable.writer` if provided,
   * which is set by AgentService in SSE mode.
   */
  async invoke(
    state: AgentState,
    config?: RunnableConfig,
  ): Promise<Partial<AgentState>> {
    const llm = this.langchainService.getDefaultModel();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const llmWithTools = (llm as any).bindTools([
      this.findDocumentTool.tool,
      this.searchDocumentsTool.tool,
      this.generateReportTool.tool,
      this.plotChartTool.tool,
    ]);

    const messages: BaseMessage[] = [
      new SystemMessage(GENERALIST_SYSTEM_PROMPT),
      ...state.messages,
    ];

    this.logger.debug(
      `Generalist stream start: historyMessages=${state.messages.length}`,
    );

    try {
      const stream = llmWithTools.stream(messages, config);
      const chunks: AIMessageChunk[] = [];

      for await (const chunk of await stream) {
        chunks.push(chunk);
        this.streamToken(chunk, config);
      }

      const merged =
        chunks.length > 0
          ? chunks.reduce((acc, chunk) => acc.concat(chunk))
          : null;

      if (!merged) {
        this.logger.error(
          `Generalist: no response received from stream (historyMessages=${state.messages.length})`,
        );
        return {
          messages: [
            new AIMessage(
              'I encountered an error: no response received. Please try again.',
            ),
          ],
        };
      }

      const toolCallCount = merged.tool_calls?.length ?? 0;

      this.logger.debug(
        `Generalist stream done: toolCalls=${toolCallCount}`,
      );

      return { messages: [merged] };
    } catch (error) {
      this.logger.error(
        `Generalist failed: ${(error as Error).message}`,
        (error as Error).stack,
      );

      // Return an AIMessage with no tool_calls so the router goes to END
      // rather than retrying indefinitely.
      return {
        messages: [
          new AIMessage(
            `I encountered an error while processing your request: ${(error as Error).message}. Please try again.`,
          ),
        ],
      };
    }
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Writes streamed text tokens to the SSE writer if one is present in config.
   * Called for every chunk during the LLM stream so the client receives tokens
   * in real time rather than waiting for the full response.
   */
  private streamToken(chunk: AIMessageChunk, config?: RunnableConfig): void {
    const writer = config?.configurable?.writer as
      | ((token: string) => void)
      | undefined;

    if (!writer) return;

    const text =
      typeof chunk.content === 'string'
        ? chunk.content
        : (chunk.content as { type: string; text?: string }[])
            .filter((b) => b.type === 'text' && b.text)
            .map((b) => b.text!)
            .join('');

    if (text) {
      writer(text);
    }
  }
}
