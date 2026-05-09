import { ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool, tool } from '@langchain/core/tools';
import { Injectable, Logger } from '@nestjs/common';
import { RunnableConfig } from '@langchain/core/runnables';
import { z } from 'zod';

import { AgentConfigurable, AnswerSource } from '../state';
import { SearchDocumentsTool } from './search-documents.tool';

// ─── Result type ──────────────────────────────────────────────────────────────

export interface GenerateReportHandlerResult {
  toolMessage: ToolMessage;
  sources: AnswerSource[];
}

// ─── Tool input schema ────────────────────────────────────────────────────────

const ReportSectionSchema = z.object({
  sectionTitle: z.string().min(1).describe('The title of this report section.'),
  query: z.string().min(1).describe(
    'A broad search query for this section derived from the user\'s original question. ' +
    'Must be general enough to find content across ALL document types (resume, CV, certificates, reports). ' +
    'Do NOT add specifics (dates, IDs, advisor names) that were not in the user\'s question.',
  ),
  docId: z
    .string()
    .optional()
    .describe(
      'Optional document ID to scope this section to one document. ' +
        'Only set this when the user explicitly asked about a specific document. ' +
        'Leave unset for person overviews, topic summaries, or any cross-document query — ' +
        'setting it will prevent finding content from other relevant documents.',
    ),
});

const GenerateReportSchema = z.object({
  title: z.string().min(1).describe('The overall title of the report.'),
  sections: z
    .array(ReportSectionSchema)
    .min(1)
    .max(8)
    .describe(
      'List of sections to include in the report. Each section has a title and a search query. ' +
        'Keep sections focused — one clear topic per section. ' +
        'Set docId on each section when the report is about a specific document.',
    ),
});

export type GenerateReportInput = z.infer<typeof GenerateReportSchema>;

// ─── Tool ─────────────────────────────────────────────────────────────────────

@Injectable()
export class GenerateReportTool {
  private readonly logger = new Logger(GenerateReportTool.name);

  /**
   * The LangChain tool definition bound to the LLM in the generalist node.
   * The dummy handler is intentional — actual execution is done by handle().
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tool: DynamicStructuredTool = tool(
    async (): Promise<string> => {
      this.logger.warn('generate_report tool invoked directly — should be called via handle()');
      return '';
    },
    {
      name: 'generate_report',
      description:
        'Gather research for a structured multi-section report by searching the knowledge base ' +
        'for each section in parallel. Use this when the user asks for a report, summary, or ' +
        'overview that requires covering multiple distinct topics or aspects. ' +
        'Set docId on each section to restrict the search to a specific document.',
      schema: GenerateReportSchema,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) as unknown as DynamicStructuredTool;

  constructor(private readonly searchDocumentsTool: SearchDocumentsTool) {}

  /**
   * Executes the generate_report tool.
   * Runs all section searches in parallel using SearchDocumentsTool.searchRaw(),
   * then combines them into a single structured ToolMessage for the LLM to
   * synthesize into the final report.
   *
   * Each section can optionally specify its own docId to scope the search
   * to a single document, preventing cross-document noise.
   *
   * @param input      Parsed tool call arguments from the LLM
   * @param toolCallId LangChain tool call ID
   * @param config     LangGraph config carrying AgentConfigurable
   */
  async handle(
    input: GenerateReportInput,
    toolCallId: string,
    config: RunnableConfig,
  ): Promise<GenerateReportHandlerResult> {
    const configurable = config?.configurable as AgentConfigurable | undefined;
    const allowedFileIds = configurable?.allowedFileIds ?? [];
    // configurable.docId is the request-level scope (e.g. when user opened a specific doc).
    // Each section can override this with its own docId.
    const requestDocId = configurable?.docId;

    this.logger.debug(
      `generate_report: "${input.title}", ${input.sections.length} section(s), allowedFiles=${allowedFileIds.length}`,
    );

    // Run all section searches in parallel
    const settled = await Promise.allSettled(
      input.sections.map((section) =>
        this.searchDocumentsTool.searchRaw(
          section.query,
          // Section-level docId takes priority, then request-level docId
          section.docId ?? requestDocId,
          allowedFileIds,
          config,
        ),
      ),
    );

    const allSources: AnswerSource[] = [];
    const sectionBlocks: string[] = [];

    for (let i = 0; i < settled.length; i++) {
      const result = settled[i];
      const section = input.sections[i];

      if (result.status === 'fulfilled') {
        const { text, sources } = result.value;
        allSources.push(...sources);

        if (text) {
          sectionBlocks.push(`## ${section.sectionTitle}\n\n${text}`);
        } else {
          sectionBlocks.push(
            `## ${section.sectionTitle}\n\nNo relevant content found for this section.`,
          );
        }
      } else {
        this.logger.error(
          `generate_report: section "${section.sectionTitle}" search failed: ${result.reason?.message ?? result.reason}`,
        );
        sectionBlocks.push(
          `## ${section.sectionTitle}\n\nSearch failed: ${result.reason?.message ?? 'Unknown error'}.`,
        );
      }
    }

    this.logger.debug(
      `generate_report done: ${sectionBlocks.length} section(s), ${allSources.length} source(s)`,
    );

    const content = [
      `Report research gathered for: "${input.title}"`,
      '',
      ...sectionBlocks,
    ].join('\n\n');

    return {
      toolMessage: new ToolMessage({ tool_call_id: toolCallId, content }),
      sources: allSources,
    };
  }
}
