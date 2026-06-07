import { AIMessageChunk, ToolMessage } from '@langchain/core/messages';
import { ToolCall } from '@langchain/core/messages/tool';
import { RunnableConfig } from '@langchain/core/runnables';
import { Injectable, Logger } from '@nestjs/common';

import {
  SearchDocumentsTool,
  SearchDocumentsInput,
} from '../tools/search-documents.tool';
import {
  GenerateReportTool,
  GenerateReportInput,
} from '../tools/generate-report.tool';
import {
  FindDocumentTool,
  FindDocumentInput,
} from '../tools/find-document.tool';
import {
  PlotChartTool,
  PlotChartInput,
} from '../tools/plot-chart.tool';
import {
  FinalAnswerTool,
  FinalAnswerInput,
} from '../tools/final-answer.tool';
// import {
//   DraftDocumentTool,
//   DraftDocumentInput,
// } from '../tools/draft-document.tool';
import {
  DraftLetterTool,
  DraftLetterInput,
} from '../tools/draft-letter.tool';
// import {
//   GetTemplateTool,
//   GetTemplateInput,
// } from '../tools/get-template.tool';
import { AgentState, AnswerSource, ChartConfig, DocumentDraft } from '../state';

/**
 * Internal shape of a single dispatched tool result. Most tools return a
 * ToolMessage + sources/charts; final_answer additionally signals that the
 * graph should terminate, plus the validated cited chunkIds and the
 * unverified flag.
 */
interface DispatchResult {
  toolMessage: ToolMessage;
  sources: AnswerSource[];
  charts?: ChartConfig[];
  draft?: DocumentDraft;
  /** Set only when this tool call was final_answer. */
  isFinal?: boolean;
  finalAnswer?: string;
  citedChunkIds?: string[];
  unverified?: boolean;
}

@Injectable()
export class ToolExecutionNode {
  private readonly logger = new Logger(ToolExecutionNode.name);

  constructor(
    private readonly searchDocumentsTool: SearchDocumentsTool,
    private readonly generateReportTool: GenerateReportTool,
    private readonly findDocumentTool: FindDocumentTool,
    private readonly plotChartTool: PlotChartTool,
    private readonly finalAnswerTool: FinalAnswerTool,
    // private readonly draftDocumentTool: DraftDocumentTool,
    private readonly draftLetterTool: DraftLetterTool,
    // private readonly getTemplateTool: GetTemplateTool,
  ) {}

  /**
   * The tool execution node — runs all tool calls requested by the last
   * AI message in parallel, then returns the results as ToolMessages.
   *
   * Flow:
   *   1. Read tool_calls from the last AIMessage in state
   *   2. Dispatch each call to the matching tool handler (in parallel)
   *   3. Collect ToolMessages + sources and return as state update
   *
   * The router will then send the updated state back to the generalist
   * node so the LLM can reason over the tool results.
   */
  async invoke(
    state: AgentState,
    config?: RunnableConfig,
  ): Promise<Partial<AgentState>> {
    const lastMessage = state.messages[state.messages.length - 1];

    const toolCalls: ToolCall[] =
      (lastMessage as AIMessageChunk)?.tool_calls ?? [];

    if (toolCalls.length === 0) {
      this.logger.warn('Tool execution node reached with no tool calls in last message');
      return {};
    }

    this.logger.debug(
      `Tool execution: dispatching ${toolCalls.length} tool call(s) in parallel`,
    );

    // Run all tool calls in parallel — mirrors murr's Promise.allSettled pattern
    const settled = await Promise.allSettled(
      toolCalls.map((toolCall) => this.dispatch(toolCall, config)),
    );

    const toolMessages: ToolMessage[] = [];
    const sources: AnswerSource[] = [];
    const charts: ChartConfig[] = [];
    let documentDraft: DocumentDraft | null = null;

    // final_answer is a terminal call. We collect its outcome here and lift
    // the relevant fields onto the returned partial state so the router can
    // end the graph (see graph.ts router checking `answerComplete`).
    let finalAnswer: string | undefined;
    let citedChunkIds: string[] | undefined;
    let unverified = false;
    let answerComplete = false;

    for (let i = 0; i < settled.length; i++) {
      const result = settled[i];
      const toolCall = toolCalls[i];

      if (result.status === 'fulfilled') {
        const r = result.value;
        toolMessages.push(r.toolMessage);
        sources.push(...r.sources);
        charts.push(...(r.charts ?? []));
        if (r.draft) documentDraft = r.draft;

        if (r.isFinal) {
          // If the LLM somehow calls final_answer twice in one response, the
          // last one wins — same as last-write-wins on graph state reducers.
          finalAnswer = r.finalAnswer;
          citedChunkIds = r.citedChunkIds;
          unverified = r.unverified ?? false;
          answerComplete = true;
        }
      } else {
        // Handler threw — build an error ToolMessage so the LLM knows what happened
        this.logger.error(
          `Tool call "${toolCall.name}" (id=${toolCall.id}) failed: ${result.reason?.message ?? result.reason}`,
        );
        toolMessages.push(
          new ToolMessage({
            tool_call_id: toolCall.id ?? '',
            content: `Tool "${toolCall.name}" failed with error: ${result.reason?.message ?? 'Unknown error'}. Please try again or use a different approach.`,
          }),
        );
      }
    }

    this.logger.debug(
      `Tool execution done: ${toolMessages.length} result(s), ${sources.length} source(s), ${charts.length} chart(s)${
        documentDraft ? `, draft="${documentDraft.title}" v${documentDraft.version}` : ''
      }${
        answerComplete ? `, final_answer=true, cited=${citedChunkIds?.length ?? 0}, unverified=${unverified}` : ''
      }`,
    );

    // Per-invocation collectors in AgentService. Sources keep flowing here so
    // AgentService still has a full retrieval set for the audit log; the
    // user-facing source chips are built later from validated citedChunkIds.
    const onSources = config?.configurable?.onSources as ((s: AnswerSource[]) => void) | undefined;
    const onCharts = config?.configurable?.onCharts as ((c: ChartConfig[]) => void) | undefined;
    const onDraft = config?.configurable?.onDraft as ((d: DocumentDraft) => void) | undefined;
    if (onSources && sources.length > 0) onSources(sources);
    if (onCharts && charts.length > 0) onCharts(charts);
    if (onDraft && documentDraft) onDraft(documentDraft);

    return {
      messages: toolMessages,
      sources,
      charts,
      ...(documentDraft && { documentDraft }),
      ...(answerComplete && {
        finalAnswer,
        citedChunkIds,
        unverified,
        answerComplete: true,
      }),
    };
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Dispatches a single tool call to the matching handler.
   * Returns the ToolMessage and sources produced by the handler.
   *
   * Adding a new tool in the future means adding a case here and
   * injecting the tool class in the constructor.
   */
  private async dispatch(
    toolCall: ToolCall,
    config?: RunnableConfig,
  ): Promise<DispatchResult> {
    const { name, args, id } = toolCall;
    const toolCallId = id ?? '';

    this.logger.debug(`Dispatching tool: "${name}" (id=${toolCallId})`);

    switch (name) {
      case 'search_documents': {
        return this.searchDocumentsTool.handle(
          args as SearchDocumentsInput,
          toolCallId,
          config ?? {},
        );
      }

      case 'generate_report': {
        return this.generateReportTool.handle(
          args as GenerateReportInput,
          toolCallId,
          config ?? {},
        );
      }

      case 'find_document': {
        return this.findDocumentTool.handle(
          args as FindDocumentInput,
          toolCallId,
          config ?? {},
        );
      }

      case 'plot_chart': {
        return this.plotChartTool.handle(
          args as PlotChartInput,
          toolCallId,
          config ?? {},
        );
      }

      // case 'draft_document': {
      //   const r = await this.draftDocumentTool.handle(
      //     args as DraftDocumentInput,
      //     toolCallId,
      //     config ?? {},
      //   );
      //   return {
      //     toolMessage: r.toolMessage,
      //     sources: [],
      //     charts: [],
      //     draft: r.draft,
      //   };
      // }

      case 'draft_letter': {
        const r = await this.draftLetterTool.handle(
          args as DraftLetterInput,
          toolCallId,
          config ?? {},
        );
        return {
          toolMessage: r.toolMessage,
          sources: [],
          charts: [],
          draft: r.draft,
        };
      }

      // case 'get_template': {
      //   return this.getTemplateTool.handle(
      //     args as GetTemplateInput,
      //     toolCallId,
      //     config ?? {},
      //   );
      // }

      case 'final_answer': {
        const r = this.finalAnswerTool.handle(
          args as FinalAnswerInput,
          toolCallId,
          config ?? {},
        );
        return {
          toolMessage: r.toolMessage,
          sources: [],
          charts: [],
          isFinal: true,
          finalAnswer: r.finalAnswer,
          citedChunkIds: r.citedChunkIds,
          unverified: r.unverified,
        };
      }

      default: {
        this.logger.warn(`Unknown tool called by LLM: "${name}"`);
        return {
          toolMessage: new ToolMessage({
            tool_call_id: toolCallId,
            content: `Unknown tool "${name}". Available tools: search_documents, generate_report, find_document, plot_chart, draft_letter, final_answer.`,
          }),
          sources: [],
          charts: [],
        };
      }
    }
  }
}
