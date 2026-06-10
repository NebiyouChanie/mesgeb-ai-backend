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
 * 
 * Values like allowedFileIds and docId are temporary
 * execution context, not conversational memory, so we 
 * pass them separately through LangGraph config instead 
 * of storing them in the graph state.
 * 
 * 
 * The reducer for finalAnswer / citedChunkIds / answerComplete is 
 * last-write-wins, not append: only the final_answer tool sets them, exactly once per turn.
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
  finalAnswer: Annotation<string>({
    reducer: (_, y) => y,
    default: () => '',
  }),
  citedChunkIds: Annotation<string[]>({
    reducer: (_, y) => y,
    default: () => [],
  }),
  answerComplete: Annotation<boolean>({
    reducer: (_, y) => y,
    default: () => false,
  }),
  unverified: Annotation<boolean>({
    reducer: (_, y) => y,
    default: () => false,
  }),
  documentDraft: Annotation<DocumentDraft | null>({
    reducer: (_, y) => y,
    default: () => null,
  }),
});

export type AgentState = typeof AgentStateAnnotation.State;

/**
 * A document chunk reference returned to the client alongside the answer.
 * Extracted from search_documents tool results and accumulated in state.sources.
 *
 * `documentId` is the parent document id used by the UI's CitationPanel
 * to load the actual PDF/image/docx — without it the chip falls back to a
 * tiny popover instead of opening the side drawer.
 */
export interface AnswerSource {
  chunkId: string;
  documentId: string;
  filename: string;
  pageNumber: number;
  /** Last page of the record/chunk range. Equals pageNumber for single-page chunks. */
  pageEnd?: number;
  excerpt: string;
  /** Full child chunk content — used by the PDF viewer for text highlighting. */
  highlightText?: string;
  vectorScore?: number;       // Weaviate hybrid score (always present after retrieval)
  rerankScore?: number;       // Cohere relevance score (only present when reranker ran)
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

export interface DocumentDraftMetadata {
  language?: 'am' | 'en' | 'am+en';
  date?: string;
  recipientName?: string;
  senderName?: string;
}

export interface DocumentDraft {
  draftId: string;
  documentType: string;
  title: string;
  /** Structured IR blocks — same schema as ExtractedTemplate.structure */
  blocks: DocumentDraftBlock[];
  /** Style overrides — merged with default house style */
  style?: DocumentDraftStyle;
  templateDocId?: string;
  metadata?: DocumentDraftMetadata;
  version: number;
  status: 'draft' | 'approved';
}

/** Inline block type for drafts — mirrors TemplateBlock but without template-specific fields */
export interface DocumentDraftBlock {
  type: string;
  content: string;
  formatting?: {
    bold?: boolean;
    underline?: boolean;
    italic?: boolean;
    alignment?: string;
    indentMm?: number;
    fontSize?: number;
    color?: string;
  };
  items?: Array<{ content: string }>;
  rows?: Array<Array<{ content: string }>>;
  /** For row blocks */
  columns?: Array<{
    widthPercent: number;
    blocks: DocumentDraftBlock[];
  }>;
}

export interface DocumentDraftStyle {
  brandColor?: string;
  bodyFontSize?: number;
  lineSpacing?: string;
  margins?: { top: number; right: number; bottom: number; left: number };
  bodyAlignment?: string;
}

/**
 * It is an in-memory structure for one user question / one graph run that
 * records every document chunk that retrieval tools exposed this turn, keyed by stable chunk id (chunkId):
 */
export interface TurnRegistry {
  /** chunkId → registered source (canonical entry per chunk in this turn) */
  byId: Map<string, AnswerSource>;
  /** Insertion-ordered list of chunk ids (for stable numbering and ordering) */
  order: string[];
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
  /** Org ID for Weaviate tenant scoping */
  orgId: string | null;
  registry: TurnRegistry;
  /** Active document draft from session, injected as context for refinement */
  currentDraft?: DocumentDraft | null;
  /** Organization profile text fields for LLM context — populated at request start */
  organizationContext?: OrganizationContext | null;
}

/**
 * Lean org profile for LLM injection. Only text fields the model needs for
 * document generation and tenant-aware answers — no visuals, no storage data.
 */
export interface OrganizationContext {
  nameAmharic: string | null;
  nameEnglish: string | null;
  description: string | null;
  profileAddress: string | null;
}


/**
 * When the model calls final_answer with citations: chunkId[], the server only accepts ids that exist in registry.byId. Anything else is dropped as hallucinated; if nothing survives, unverified
*/

export function createTurnRegistry(): TurnRegistry {
  return { byId: new Map(), order: [] };
}

/**
 * Adds chunks to the registry, deduping by chunkId and keeping the highest
 * rerankScore seen for each chunk. Returns the canonical AnswerSource for
 * each input (so tools can render `[Source N]` consistently across calls).
 */
export function registerChunks(
  registry: TurnRegistry,
  chunks: AnswerSource[],
): AnswerSource[] {
  return chunks.map((c) => {
    const existing = registry.byId.get(c.chunkId);
    if (existing) {
      if ((c.rerankScore ?? 0) > (existing.rerankScore ?? 0)) {
        existing.rerankScore = c.rerankScore;
        existing.excerpt = c.excerpt;
      }
      return existing;
    }
    registry.byId.set(c.chunkId, c);
    registry.order.push(c.chunkId);
    return c;
  });
}

/** 1-based source number for a chunkId in the current registry. 
 * 
 * Without a shared list, “Source 1” from the first call could collide with “Source 1” from the second call.
 * order is the global sequence: the first new chunk id registered becomes Source 1, the next new id Source 2, and so on, no matter which tool call produced them.
*/

export function sourceNumber(registry: TurnRegistry, chunkId: string): number {
  return registry.order.indexOf(chunkId) + 1;
}


/**
 * Why keep the better score and refresh excerpt?
Scores — Later retrieval might be more on-query (higher rerank) than an earlier hit; keeping the stronger signal matches “most relevant representation this turn.”
Excerpt — The snippet shown with the source often comes from the hit text; a better-scoring hit may have a more useful excerpt for the same chunk.

 */