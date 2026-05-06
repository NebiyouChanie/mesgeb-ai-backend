import { BaseMessage } from '@langchain/core/messages';
import { Annotation } from '@langchain/langgraph';

/**
 * Graph state for the agentic loop.
 *
 * - messages: full conversation history — human turns, AI responses, tool
 *   calls, and tool results. New messages are appended each turn.
 * - sources: document references accumulated from search_documents tool calls.
 *   Returned to the client after the graph finishes so the UI can show citations.
 * - charts: chart configs accumulated from plot_chart tool calls.
 *   Sent to the client via SSE so the UI can render them inline.
 *
 * Request-scoped values that nodes need (allowedFileIds, docId) are NOT stored
 * here — they are passed via LangGraph's `configurable` field so they stay out
 * of the conversation state.
 */
export const AgentStateAnnotation = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: (x, y) => x.concat(y),
    default: () => [],
  }),
  sources: Annotation<AnswerSource[]>({
    reducer: (x, y) => x.concat(y),
    default: () => [],
  }),
  charts: Annotation<ChartConfig[]>({
    reducer: (x, y) => x.concat(y),
    default: () => [],
  }),
});

export type AgentState = typeof AgentStateAnnotation.State;

/**
 * A document chunk reference returned to the client alongside the answer.
 * Extracted from search_documents tool results and accumulated in state.sources.
 */
export interface AnswerSource {
  filename: string;
  pageNumber: number;
  excerpt: string;
  documentId: string;
}

export interface ChartDataset {
  label: string;
  data: number[];
  backgroundColor?: string | string[];
  borderColor?: string | string[];
}

export interface ChartScaleAxis {
  display?: boolean;
  title?: { display?: boolean; text?: string };
}

export interface ChartConfig {
  type: 'line' | 'bar' | 'pie';
  title?: string;
  labels: string[];
  datasets: ChartDataset[];
  options?: {
    responsive?: boolean;
    scales?: { x?: ChartScaleAxis; y?: ChartScaleAxis };
  };
}

/**
 * Request-scoped values passed through LangGraph's configurable field.
 * Every node and tool handler can read these without them being part of state.
 */
export interface AgentConfigurable {
  /** File IDs this user is allowed to access */
  allowedFileIds: string[];
  /** Optional: scope search to a specific document */
  docId?: string;
}
