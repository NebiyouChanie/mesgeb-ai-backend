import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AgentConfigurable, AnswerSource } from '../state';

const FinalAnswerSchema = z.object({
  answer: z
    .string()
    .min(1)
    .describe(
      'The final user-facing answer in Markdown. May reference sources as [Source N]; ' +
      'numbering is rendered by the server and must match the citations array.',
    ),
  citations: z
    .array(z.string().min(1))
    .describe(
      'List of chunk_id strings that were actually used to support the answer. ' +
      'Each entry must exactly match a chunk_id shown in the tool results. ' +
      'Empty array means no documents support the answer.',
    ),
});

export type FinalAnswerInput = z.infer<typeof FinalAnswerSchema>;

export interface FinalAnswerHandlerResult {
  toolMessage: ToolMessage;
  finalAnswer: string;
  citedChunkIds: string[];   // post-validation
  unverified: boolean;
}

@Injectable()
export class FinalAnswerTool {
  private readonly logger = new Logger(FinalAnswerTool.name);

  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => '',
    {
      name: 'final_answer',
      description:
        'Submit the final answer to the user. Use this once you have enough information ' +
        'to answer (or once you have decided you cannot answer from the documents). ' +
        'You MUST cite using chunk_id strings copied verbatim from the tool results.',
      schema: FinalAnswerSchema,
    },
  ) as unknown as DynamicStructuredTool;

  handle(
    input: FinalAnswerInput,
    toolCallId: string,
    config: RunnableConfig,
  ): FinalAnswerHandlerResult {
    const registry = (config.configurable as AgentConfigurable).registry;

    this.logger.debug(
      `[SOURCE_TRACE] ── final_answer received ───────────────────────────────────`,
    );
    this.logger.debug(
      `[SOURCE_TRACE] LLM submitted ${input.citations.length} citation(s), registry has ${registry.order.length} known chunk(s)`,
    );
    input.citations.forEach((id, i) => {
      this.logger.debug(`[SOURCE_TRACE]   citation[${i}] chunkId=${id}`);
    });

    const validIds = new Set(registry.byId.keys());
    const cleanCitations: string[] = [];
    const dropped: string[] = [];

    for (const id of input.citations) {
      if (validIds.has(id)) cleanCitations.push(id);
      else dropped.push(id);
    }

    if (dropped.length > 0) {
      this.logger.warn(
        `final_answer: dropped ${dropped.length} unknown chunk_id(s) ` +
        `(model hallucinated): ${dropped.slice(0, 3).join(', ')}...`,
      );
      dropped.forEach((id, i) => {
        this.logger.debug(`[SOURCE_TRACE]   dropped[${i}] chunkId=${id} (not in registry — hallucinated)`);
      });
    }

    this.logger.debug(
      `[SOURCE_TRACE] validation: ${cleanCitations.length} valid / ${dropped.length} dropped`,
    );
    cleanCitations.forEach((id, i) => {
      const s = registry.byId.get(id)!;
      this.logger.log(
        `[SOURCE_TRACE]   valid[${i}] chunkId=${id} file="${s.filename}" page=${s.pageNumber}`,
      );
    });

    const unverified = cleanCitations.length === 0;
    if (unverified) {
      this.logger.debug(`[SOURCE_TRACE] → unverified=true (no valid citations survived)`);
    }
    this.logger.debug(`[SOURCE_TRACE] ── final_answer END ─────────────────────────────────────`);

    return {
      toolMessage: new ToolMessage({
        tool_call_id: toolCallId,
        content: 'final_answer accepted',
      }),
      finalAnswer: input.answer,
      citedChunkIds: cleanCitations,
      unverified,
    };
  }
}