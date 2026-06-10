import {
  AIMessage,
  AIMessageChunk,
  BaseMessage,
  HumanMessage,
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
// import { DraftDocumentTool } from '../tools/draft-document.tool';
import { DraftLetterTool } from '../tools/draft-letter.tool';
// import { GetTemplateTool } from '../tools/get-template.tool';
import { AgentState, AgentConfigurable } from '../state';
import { FinalAnswerTool } from '../tools/final-answer.tool';

/**
 * Per-request streaming state for the generalist node.
 *
 * `GeneralistNode` is a NestJS singleton, so streaming state MUST NOT live on
 * `this` — concurrent requests would overwrite each other's buffers. Instead
 * we construct one `AnswerStreamState` per `invoke()` call and pass it into
 * `streamToken`. It dies with the call stack.
 *
 * The state machine handles the fact that with the `final_answer` tool, the
 * answer text arrives as a streaming JSON `args` field (the model writes
 * `{"answer":"...","citations":[...]}` token by token). We extract characters
 * that fall inside the `answer` JSON string and emit them to the SSE writer
 * so the user sees the answer typing in real time.
 *
 * For other tool calls (search_documents, generate_report, find_document,
 * plot_chart) we ignore the streaming args entirely — the user does not need
 * to see the model typing JSON arguments for an action.
 */
class AnswerStreamState {
  /**
   * toolCallIndex -> per-call buffer state.
   *
   * `isFinalAnswer` is set from the first delta where `name` is present;
   * subsequent continuation deltas carry only `args` and are matched by
   * `index`. `null` means we have not seen the name yet — be conservative
   * and emit nothing until we know.
   */
  private readonly buffers = new Map<
    number,
    { emitted: number; full: string; isFinalAnswer: boolean | null }
  >();

  /**
   * Returns the new piece of the `answer` JSON string that should be written
   * to the SSE stream, or '' when nothing should be emitted yet (e.g. the
   * call is for another tool, or we have not yet seen the opening `"answer":"`).
   */
  handleDelta(
    toolCallIndex: number,
    name: string | undefined,
    argsDelta: string,
  ): string {
    let buf = this.buffers.get(toolCallIndex);
    if (!buf) {
      buf = { emitted: 0, full: '', isFinalAnswer: null };
      this.buffers.set(toolCallIndex, buf);
    }

    if (name !== undefined) {
      buf.isFinalAnswer = name === 'final_answer';
    }

    // Skip until we have classified this index AND it is final_answer.
    if (buf.isFinalAnswer !== true) return '';
    if (!argsDelta) return '';

    buf.full += argsDelta;
    return this.extractAnswerDelta(buf);
  }

  /**
   * Walks the streaming JSON to find the `answer` string value and returns
   * any unescaped characters that have not yet been emitted.
   *
   * The model is instructed in the prompt to emit `answer` first, so by the
   * time `citations` starts arriving the answer string is already closed and
   * we return ''. If the model ever flips field order, the user sees the
   * answer all at once at the end — degraded UX but not a correctness bug.
   */
  private extractAnswerDelta(buf: { emitted: number; full: string }): string {
    const start = buf.full.indexOf('"answer"');
    if (start < 0) return '';
    const colon = buf.full.indexOf(':', start);
    if (colon < 0) return '';
    const openQuote = buf.full.indexOf('"', colon + 1);
    if (openQuote < 0) return '';

    // Walk forward from openQuote+1, respecting JSON escapes, stop at the
    // first unescaped closing quote OR at the end of the buffer.
    let i = openQuote + 1;
    let unescaped = '';
    while (i < buf.full.length) {
      const ch = buf.full[i];
      if (ch === '\\' && i + 1 < buf.full.length) {
        // Decode the JSON escape using the JSON parser itself — handles
        // \n, \t, \", \\, \/, \b, \f, \r and \uXXXX uniformly.
        const next = buf.full[i + 1];
        if (next === 'u' && i + 5 < buf.full.length) {
          unescaped += JSON.parse(`"\\${buf.full.slice(i + 1, i + 6)}"`);
          i += 6;
        } else {
          unescaped += JSON.parse(`"\\${next}"`);
          i += 2;
        }
        continue;
      }
      if (ch === '"') break;
      unescaped += ch;
      i += 1;
    }

    const newPart = unescaped.slice(buf.emitted);
    buf.emitted = unescaped.length;
    return newPart;
  }
}

@Injectable()
export class GeneralistNode {
  private readonly logger = new Logger(GeneralistNode.name);

  constructor(
    private readonly langchainService: LangchainService,
    private readonly searchDocumentsTool: SearchDocumentsTool,
    private readonly generateReportTool: GenerateReportTool,
    private readonly findDocumentTool: FindDocumentTool,
    private readonly plotChartTool: PlotChartTool,
    // private readonly draftDocumentTool: DraftDocumentTool,
    private readonly draftLetterTool: DraftLetterTool,
    // private readonly getTemplateTool: GetTemplateTool,
    private readonly finalAnswerTool: FinalAnswerTool,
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
   * which is set by AgentService in SSE mode. Since the model is required
   * to emit its answer through the `final_answer` tool, the streamed text
   * comes from the tool's JSON args, not from message content — see
   * `AnswerStreamState` for details.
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
      // this.draftDocumentTool.tool,
      this.draftLetterTool.tool,
      // this.getTemplateTool.tool,
      this.finalAnswerTool.tool,
    ]);

    const configurable = config?.configurable as AgentConfigurable | undefined;

    // Filter out any SystemMessage from history — Gemini requires the system
    // message to be the first (and only) element of its type. The conversation
    // summarizer may inject a SystemMessage for compressed history, and previous
    // loop iterations will have accumulated SystemMessages in state.messages.
    const history = state.messages.filter((m) => !(m instanceof SystemMessage));

    const messages: BaseMessage[] = [
      new SystemMessage(GENERALIST_SYSTEM_PROMPT),
    ];

    // Inject current date so the LLM is always aware of the real date.
    // Placed right after the system prompt so it's always visible regardless
    // of history length or summarization.
    const today = new Date().toLocaleDateString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    });
    messages.push(new HumanMessage(
      `[SYSTEM CONTEXT]\nCurrent date: ${today}\n\nUse this date when the user asks about the date, when filling dates in documents or letters, or when reasoning about time-sensitive information. You should be aware of today's date.`,
    ));

    // Inject organization context so the LLM knows which org it's assisting.
    // Placed right after the system prompt so it's always visible regardless
    // of history length or summarization.
    if (configurable?.organizationContext) {
      const ctx = configurable.organizationContext;
      const lines: string[] = [
        'ORGANIZATION CONTEXT (the organization you are assisting):',
      ];
      if (ctx.nameAmharic) lines.push(`- Name (Amharic): ${ctx.nameAmharic}`);
      if (ctx.nameEnglish) lines.push(`- Name (English): ${ctx.nameEnglish}`);
      if (ctx.description) lines.push(`- Description: ${ctx.description}`);
      if (ctx.profileAddress) lines.push(`- Address: ${ctx.profileAddress}`);
      lines.push('');
      lines.push(
        'Use this when generating documents (this organization is the sender) ' +
        'or when the user asks about the organization. ' +
        'Do not volunteer these facts in unrelated answers. ' +
        'When introducing yourself, say you are [Org English Name]\'s knowledge assistant, powered by Mezgeb AI.',
      );
      messages.push(new HumanMessage(lines.join('\n')));
    }

    // Inject active draft content so the LLM can refine it. Placed after org
    // context and before conversation messages so the LLM always has the
    // full draft regardless of history summarization.
    if (configurable?.currentDraft) {
      const d = configurable.currentDraft;
      const blocksJson = JSON.stringify(d.blocks, null, 2);
      messages.push(new HumanMessage(
        `[ACTIVE DOCUMENT DRAFT (v${d.version}, draftId="${d.draftId}")]\n` +
        `Title: ${d.title}\n` +
        `Type: ${d.documentType}\n` +
        `\n--- BLOCKS (structured IR) ---\n${blocksJson}\n--- END ---\n\n` +
        `When the user asks for changes to this document, call draft_document with the ` +
        `updated blocks array and the same draftId "${d.draftId}". ` +
        `If the user's message is unrelated to this draft, answer normally without mentioning it.`,
      ));
    }

    // Append filtered conversation history after context messages
    messages.push(...history);

    this.logger.debug(
      `Generalist stream start: historyMessages=${state.messages.length}`,
    );

    // Per-request streaming state. Lives on the call stack, dies with invoke().
    // This mirrors the per-stream isolation that murr-integration-platform's
    // ContentBlockManager achieves via per-request construction.
    const answerStream = new AnswerStreamState();

    try {
      const stream = llmWithTools.stream(messages, config);
      const chunks: AIMessageChunk[] = [];

      for await (const chunk of await stream) {
        chunks.push(chunk);
        this.streamToken(chunk, answerStream, config);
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
   * Writes streamed text to the SSE writer if one is present in config.
   * Two paths:
   * 1. Plain text content (extended-thinking text, fallback when the model
   *    does NOT use final_answer). Emitted verbatim.
   * 2. final_answer tool args — incrementally extract the `answer` string
   *    from the streaming JSON via `AnswerStreamState`.
   */
  private streamToken(
    chunk: AIMessageChunk,
    answerStream: AnswerStreamState,
    config?: RunnableConfig,
  ): void {
    const writer = config?.configurable?.writer as
      | ((token: string) => void)
      | undefined;

    if (!writer) return;

    // 1. Plain text content — keep current behavior for legacy paths and for
    // providers that emit thinking text on the side. Once the model commits
    // to final_answer this is typically empty.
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

    // 2. final_answer tool args — incrementally extract the `answer` field.
    // tool_call_chunks is the streaming form of tool_calls. The first chunk
    // for a given index carries `name`; later chunks carry only the
    // accumulating `args` string and must be matched by `index`.
    for (const tcChunk of chunk.tool_call_chunks ?? []) {
      const slice = answerStream.handleDelta(
        tcChunk.index ?? 0,
        tcChunk.name,
        tcChunk.args ?? '',
      );
      if (slice) writer(slice);
    }
  }
}
