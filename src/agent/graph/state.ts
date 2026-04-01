import { Document } from '@langchain/core/documents';

/**
 * The state object that flows through every node in the LangGraph.
 * Each node receives the full state and returns a partial update.
 */
export interface AgentState {
  /** The user's question */
  question: string;

  /** The embedded vector of the question (set by embed node) */
  questionVector: number[];

  history: { role: 'human' | 'ai'; content: string }[];

  /** Chunks retrieved from Weaviate (set by retrieve node) */
  retrievedChunks: RetrievedChunk[];

  /** Whether retrieved chunks are relevant (set by grade node) */
  chunksAreRelevant: boolean;

  /** The final generated answer (set by generate node) */
  answer: string;

  /** Source references for the answer (set by generate node) */
  sources: AnswerSource[];

  /** How many times we have retried retrieval */
  retryCount: number;

  /** File IDs this user is allowed to access (resolved from document_access table) */
  allowedFileIds: string[];

  /** Optional: filter search to a specific document */
  docId?: string;
}

export interface RetrievedChunk {
  content: string;
  filename: string;
  pageNumber: number;
  score: number;
}

export interface AnswerSource {
  filename: string;
  pageNumber: number;
  excerpt: string;
}
