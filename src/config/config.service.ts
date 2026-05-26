import { Injectable } from '@nestjs/common';

@Injectable()
export class AppConfigService {
  // ─── LLM ───────────────────────────────────────────────────────────────────
  get googleApiKey(): string | undefined {
    return process.env.GOOGLE_API_KEY;
  }
  
  get deepseekApiKey(): string | undefined {
    return process.env.DEEPSEEK_API_KEY;
  }

  get openaiApiKey(): string | undefined {
    return process.env.OPENAI_API_KEY;
  }

  get anthropicApiKey(): string | undefined {
    return process.env.ANTHROPIC_API_KEY;
  }

  get ollamaBaseUrl(): string {
    return process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
  }

  get llmModel(): string {
    return process.env.LLM_MODEL ?? 'gemma-3-4b';
  }

  get embeddingModel(): string {
    return process.env.EMBEDDING_MODEL ?? 'gemini-embedding-001';
  }

  // ─── Weaviate ──────────────────────────────────────────────────────────────
  get weaviateHost(): string {
    return process.env.WEAVIATE_HOST ?? 'localhost';
  }

  get weaviatePort(): number {
    return parseInt(process.env.WEAVIATE_PORT ?? '8080', 10);
  }

  // ─── Pipeline ──────────────────────────────────────────────────────────────
  get uploadDir(): string {
    return process.env.UPLOAD_DIR ?? '/tmp/knowledge-mvp-uploads';
  }

  get filesStorageDir(): string {
    return process.env.FILES_STORAGE_DIR ?? '/tmp/knowledge-files';
  }

  get filesTempDir(): string {
    return process.env.FILES_TEMP_DIR ?? '/tmp/knowledge-uploads';
  }

  get filesMaxSizeMb(): number {
    return parseInt(process.env.FILES_MAX_SIZE_MB ?? '100', 10);
  }

  get parentChunkSize(): number {
    return parseInt(process.env.PARENT_CHUNK_SIZE ?? '2500', 10);
  }

  get parentChunkOverlap(): number {
    return parseInt(process.env.PARENT_CHUNK_OVERLAP ?? '200', 10);
  }

  get childChunkSize(): number {
    return parseInt(process.env.CHILD_CHUNK_SIZE ?? '500', 10);
  }

  get childChunkOverlap(): number {
    return parseInt(process.env.CHILD_CHUNK_OVERLAP ?? '50', 10);
  }

  /** Log a warning when a single record exceeds this size (chars). */
  get recordSizeWarning(): number {
    return parseInt(process.env.RECORD_SIZE_WARNING ?? '15000', 10);
  }

  /** Force-split a record only when it exceeds this ceiling (chars). */
  get recordSizeCeiling(): number {
    return parseInt(process.env.RECORD_SIZE_CEILING ?? '40000', 10);
  }

  /** How many child chunks to retrieve before the parent lookup step. */
  get topKChildSearch(): number {
    return parseInt(process.env.TOP_K_CHILD_SEARCH ?? '20', 10);
  }

  get topKRetrieval(): number {
    return parseInt(process.env.TOP_K_RETRIEVAL ?? '5', 10);
  }

  get minChunkScore(): number {
    return parseFloat(process.env.MIN_CHUNK_SCORE ?? '0.55');
  }

  // ─── VLM ───────────────────────────────────────────────────────────────────
  get vlmEnabled(): boolean {
    return process.env.VLM_ENABLED?.toLowerCase() !== 'false';
  }

  get vlmModel(): string {
    return process.env.VLM_MODEL ?? 'gemini-2.0-flash';
  }

  get vlmBatchSize(): number {
    return parseInt(process.env.VLM_BATCH_SIZE ?? '5', 10);
  }

  get vlmMaxPages(): number {
    return parseInt(process.env.VLM_MAX_PAGES ?? '500', 10);
  }

  // ─── Extractors ────────────────────────────────────────────────────────────
  get unstructuredApiKey(): string | undefined {
    return process.env.UNSTRUCTURED_API_KEY;
  }

  get azureDocIntelEndpoint(): string | undefined {
    return process.env.AZURE_DOC_INTEL_ENDPOINT;
  }

  get azureDocIntelKey(): string | undefined {
    return process.env.AZURE_DOC_INTEL_KEY;
  }

  // ─── Cohere ────────────────────────────────────────────────────────────────
  get cohereEnabled(): boolean {
    return process.env.COHERE_ENABLED?.toLowerCase() === 'true';
  }

  get cohereApiKey(): string | undefined {
    return process.env.COHERE_API_KEY;
  }

  get cohereRerankModel(): string {
    return process.env.COHERE_RERANK_MODEL ?? 'rerank-multilingual-v3.0';
  }

  /**
   * Minimum Cohere relevance score for a chunk to survive the rerank gate.
   * Replaces the old hard-coded `THRESHOLD = 0.3` inside RerankerService.
   * `rerankScore` is comparable across queries, so a tuned global value is viable.
   */
  get rerankerMinScore(): number {
    return parseFloat(process.env.RERANKER_MIN_SCORE ?? '0.5');
  }

  /** How many parent chunks to retrieve from Weaviate before reranking. */
  get topKCandidates(): number {
    return parseInt(process.env.TOP_K_CANDIDATES ?? '20', 10);
  }

  /** Hard cap on the number of chunks shown to the LLM per tool call. */
  get topNToLLM(): number {
    return parseInt(process.env.TOP_N_TO_LLM ?? '8', 10);
  }

  // ─── Faithfulness checker ─────────────────────────────────────────────────
  get faithfulnessCheckEnabled(): boolean {
    return process.env.FAITHFULNESS_CHECK_ENABLED?.toLowerCase() === 'true';
  }

  get faithfulnessModel(): string {
    return process.env.FAITHFULNESS_MODEL ?? 'gemini-2.5-flash';
  }

  // ─── Langfuse ──────────────────────────────────────────────────────────────
  get langfuse() {
    return {
      publicKey: process.env.LANGFUSE_PUBLIC_KEY,
      secretKey: process.env.LANGFUSE_SECRET_KEY,
      baseUrl:   process.env.LANGFUSE_BASE_URL,
    };
  }

  // ─── Scan preprocessing ────────────────────────────────────────────────────
  /**
   * Whether to apply image preprocessing (background subtraction, contrast
   * stretch, bilateral filter, sharpen) before sending images to the VLM.
   * Enabled by default — set SCAN_PREPROCESSING_ENABLED=false to disable.
   */
  get scanPreprocessingEnabled(): boolean {
    return process.env.SCAN_PREPROCESSING_ENABLED?.toLowerCase() !== 'false';
  }

  // ─── Validation ────────────────────────────────────────────────────────────
  /**
   * Call this on startup to fail fast if required config is missing.
   */
  validate(): void {
    const hasAnyLlmKey =
      this.googleApiKey ||
      this.openaiApiKey ||
      this.anthropicApiKey ||
      this.ollamaBaseUrl;

    if (!hasAnyLlmKey) {
      throw new Error(
        'No LLM provider configured. Set at least one of: ' +
        'GOOGLE_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, or OLLAMA_BASE_URL',
      );
    }
  }
}