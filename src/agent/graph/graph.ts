import {
  AIMessage,
  AIMessageChunk,
} from '@langchain/core/messages';
import { END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';

import { GeneralistNode } from './nodes/generalist.node';
import { ToolExecutionNode } from './nodes/tool-execution.node';
import { AgentState, AgentStateAnnotation } from './state';

const NODE_GENERALIST = 'generalist';
const NODE_TOOL_EXECUTION = 'tool_execution';

@Injectable()
export class AgentGraphBuilder implements OnModuleInit {
  private readonly logger = new Logger(AgentGraphBuilder.name);

  // Compiled graph — built once on module init and reused for all requests.
  // The graph shape is fixed (one tool, one agent) so there is no reason
  // to recompile per request the way murr does for its multi-tenant,
  // dynamically-configured agent graphs.
  // The type changes as nodes are added, so use any rather than the bare StateGraph compile signature.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private compiledGraph: any;

  constructor(
    private readonly generalistNode: GeneralistNode,
    private readonly toolExecutionNode: ToolExecutionNode,
  ) {}

  onModuleInit(): void {
    this.compiledGraph = this.compile();
    this.logger.log('Agent graph compiled and ready');
  }

  /**
   * Returns the compiled graph for use by AgentService.
   * The graph is built once and shared across all requests.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getGraph(): any {
    return this.compiledGraph;
  }

  // ─── Private ────────────────────────────────────────────────────────────────

  private compile() {
    // MemorySaver keeps graph checkpoints in memory per thread_id (= sessionId).
    // This enables multi-turn conversations where the LLM calls tools across
    // multiple turns — the graph state persists between invocations within
    // the same session for the lifetime of the server process.
    // For a production upgrade, swap MemorySaver for a database-backed checkpointer.
    const checkpointer = new MemorySaver();

    const workflow = new StateGraph(AgentStateAnnotation)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .addNode(NODE_GENERALIST, this.generalistNode.invoke.bind(this.generalistNode) as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .addNode(NODE_TOOL_EXECUTION, this.toolExecutionNode.invoke.bind(this.toolExecutionNode) as any)
      .addEdge(START, NODE_GENERALIST)
      .addConditionalEdges(NODE_GENERALIST, this.router.bind(this))
      .addConditionalEdges(NODE_TOOL_EXECUTION, this.router.bind(this));

    return workflow.compile({ checkpointer });
  }

  /**
   * Routes to the next node after each generalist or tool execution turn.
   *
   * Logic:
   * - state.answerComplete is true          → END         (final_answer was just executed)
   * - Last message is AI with tool_calls    → tool_execution (LLM wants to call tools)
   * - Last message is AI with no tool_calls → END         (LLM produced plain-text answer; legacy path)
   * - Last message is a ToolMessage         → generalist   (tool results ready for LLM)
   */
  private router(state: AgentState): typeof NODE_GENERALIST | typeof NODE_TOOL_EXECUTION | typeof END {
    // PRIORITY 1: final_answer was executed in the previous tool execution pass.
    // Even if the LLM called another tool alongside final_answer (a stray
    // search_documents in the same response), we still terminate — the
    // structured answer + validated citations have already been captured on
    // graph state and going back to the generalist would just produce an
    // unwanted second answer.
    if (state.answerComplete) {
      return END;
    }

    const lastMessage = state.messages[state.messages.length - 1];

    if (
      lastMessage instanceof AIMessage ||
      lastMessage instanceof AIMessageChunk
    ) {
      const toolCalls = lastMessage.tool_calls ?? [];

      if (toolCalls.length > 0) {
        return NODE_TOOL_EXECUTION;
      }

      return END;
    }

    // ToolMessage(s) were just appended — send back to generalist so the LLM
    // can reason over the tool results and decide what to do next.
    return NODE_GENERALIST;
  }
}
