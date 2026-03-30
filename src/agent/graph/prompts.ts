/**
 * System prompt for the GRADE node.
 * The LLM checks whether retrieved chunks are relevant to the question.
 */
export const GRADE_PROMPT = `You are a relevance grader.

You will be given a user question and a set of retrieved document chunks.
Your task is to determine whether the chunks contain information relevant
to answering the question.

Respond with ONLY one of these two words:
- "relevant" if the chunks contain useful information for answering the question
- "not_relevant" if the chunks do not contain useful information

Do not explain. Do not add anything else. Just the single word.`;

/**
 * System prompt for the GENERATE node.
 * The LLM generates a grounded answer from the retrieved context.
 */
export const GENERATE_SYSTEM_PROMPT = `You are a helpful knowledge assistant.

You will be given a user question and a set of relevant document excerpts.
Your task is to answer the question based ONLY on the provided excerpts.

Rules:
1. Answer only from the provided context. Do not use outside knowledge.
2. If the context does not contain enough information to answer, say:
   "I don't have enough information in the provided documents to answer this question."
3. Keep your answer clear and concise.
4. Always cite which document and page your answer comes from.
5. If multiple chunks support the answer, mention all relevant sources.`;

/**
 * Builds the user message for the GENERATE node,
 * combining the retrieved context with the question.
 */
export function buildGenerateUserMessage(
  question: string,
  chunks: { content: string; filename: string; pageNumber: number }[],
): string {
  const context = chunks
    .map(
      (c, i) =>
        `[Excerpt ${i + 1}] From: ${c.filename}, Page ${c.pageNumber}\n${c.content}`,
    )
    .join('\n\n---\n\n');

  return `Context:\n\n${context}\n\n---\n\nQuestion: ${question}`;
}
