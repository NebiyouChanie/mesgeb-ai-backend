import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

// Load .env before validation — NestJS ConfigModule hasn't run yet at import time.
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('dotenv').config();

/**
 * Validates required environment variables at module load time — before
 * NestFactory.create() tries to connect to MySQL/Weaviate/etc.
 *
 * Same pattern as murr-integration-platform: top-level Joi.assert().
 * If any required var is missing, the process crashes immediately with
 * a clear message listing every problem, instead of a cryptic DB error.
 */
const envSchema = z.object({
  // Database (required)
  DB_HOST:     z.string().min(1, 'DB_HOST is required'),
  DB_USER:     z.string().min(1, 'DB_USER is required'),
  DB_PASSWORD: z.string().min(1, 'DB_PASSWORD is required'),
  DB_NAME:     z.string().min(1, 'DB_NAME is required'),

  // Weaviate (required)
  WEAVIATE_HOST: z.string().min(1, 'WEAVIATE_HOST is required'),

  // Auth (optional for local dev without Clerk)
  CLERK_SECRET_KEY:      z.string().min(1).optional(),
  CLERK_PUBLISHABLE_KEY: z.string().min(1).optional(),

  // LLM providers (at least one checked below)
  GOOGLE_API_KEY:    z.string().optional(),
  OPENAI_API_KEY:    z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  DEEPSEEK_API_KEY:  z.string().optional(),
  OLLAMA_BASE_URL:   z.string().optional(),
});

const envResult = envSchema.safeParse(process.env);
if (!envResult.success) {
  const missing = envResult.error.issues
    .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
    .join('\n');
  throw new Error(`Environment validation failed:\n${missing}`);
}
if (
  !envResult.data.GOOGLE_API_KEY &&
  !envResult.data.OPENAI_API_KEY &&
  !envResult.data.ANTHROPIC_API_KEY &&
  !envResult.data.DEEPSEEK_API_KEY &&
  !envResult.data.OLLAMA_BASE_URL
) {
  throw new Error(
    'No LLM provider configured. Set at least one of: ' +
    'GOOGLE_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, DEEPSEEK_API_KEY, or OLLAMA_BASE_URL',
  );
}

/**
 * DB-backed overrides for runtime-editable settings.
 * Populated by SystemAdminService.loadSystemSettings() at startup.
 * NULL values are ignored (env var / hardcoded default used instead).
 */
interface DbOverrides {
  llmModel?: string | null;
  embeddingModel?: string | null;
  vlmModel?: string | null;
  faithfulnessModel?: string | null;
  cohereRerankModel?: string | null;
  vlmEnabled?: boolean | null;
  faithfulnessCheckEnabled?: boolean | null;
  cohereEnabled?: boolean | null;
  scanPreprocessingEnabled?: boolean | null;
  parentChunkSize?: number | null;
  parentChunkOverlap?: number | null;
  childChunkSize?: number | null;
  childChunkOverlap?: number | null;
  topKRetrieval?: number | null;
  topNToLLM?: number | null;
  minChunkScore?: number | null;
  rerankerMinScore?: number | null;
  modelPrices?: Record<string, { input: number; output: number }> | null;
}

@Injectable()
export class AppConfigService {
  private readonly logger = new Logger(AppConfigService.name);

  /** Static cache — set once on startup, updated on PATCH. */
  private static db: DbOverrides = {};

  static setDbOverrides(overrides: DbOverrides): void {
    AppConfigService.db = overrides;
  }

  private get db(): DbOverrides {
    return AppConfigService.db;
  }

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
    return this.db.llmModel ?? process.env.LLM_MODEL ?? 'gemma-3-4b';
  }

  get embeddingModel(): string {
    return this.db.embeddingModel ?? process.env.EMBEDDING_MODEL ?? 'gemini-embedding-001';
  }

  // ─── Weaviate ──────────────────────────────────────────────────────────────
  get weaviateHost(): string {
    return process.env.WEAVIATE_HOST ?? 'localhost';
  }

  get weaviatePort(): number {
    return parseInt(process.env.WEAVIATE_PORT ?? '8080', 10);
  }

  get weaviateGrpcPort(): number {
    return parseInt(process.env.WEAVIATE_GRPC_PORT ?? '50051', 10);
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
    return this.db.parentChunkSize ?? parseInt(process.env.PARENT_CHUNK_SIZE ?? '2500', 10);
  }

  get parentChunkOverlap(): number {
    return this.db.parentChunkOverlap ?? parseInt(process.env.PARENT_CHUNK_OVERLAP ?? '200', 10);
  }

  get childChunkSize(): number {
    return this.db.childChunkSize ?? parseInt(process.env.CHILD_CHUNK_SIZE ?? '500', 10);
  }

  get childChunkOverlap(): number {
    return this.db.childChunkOverlap ?? parseInt(process.env.CHILD_CHUNK_OVERLAP ?? '50', 10);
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
    return this.db.topKRetrieval ?? parseInt(process.env.TOP_K_RETRIEVAL ?? '5', 10);
  }

  get minChunkScore(): number {
    return this.db.minChunkScore ?? parseFloat(process.env.MIN_CHUNK_SCORE ?? '0.55');
  }

  // ─── VLM ───────────────────────────────────────────────────────────────────
  get vlmEnabled(): boolean {
    if (this.db.vlmEnabled != null) return this.db.vlmEnabled;
    return process.env.VLM_ENABLED?.toLowerCase() !== 'false';
  }

  get vlmModel(): string {
    return this.db.vlmModel ?? process.env.VLM_MODEL ?? 'gemini-2.0-flash';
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
    if (this.db.cohereEnabled != null) return this.db.cohereEnabled;
    return process.env.COHERE_ENABLED?.toLowerCase() === 'true';
  }

  get cohereApiKey(): string | undefined {
    return process.env.COHERE_API_KEY;
  }

  get cohereRerankModel(): string {
    return this.db.cohereRerankModel ?? process.env.COHERE_RERANK_MODEL ?? 'rerank-multilingual-v3.0';
  }

  get rerankerMinScore(): number {
    return this.db.rerankerMinScore ?? parseFloat(process.env.RERANKER_MIN_SCORE ?? '0.5');
  }

  /** How many parent chunks to retrieve from Weaviate before reranking. */
  get topKCandidates(): number {
    return parseInt(process.env.TOP_K_CANDIDATES ?? '20', 10);
  }

  /** Hard cap on the number of chunks shown to the LLM per tool call. */
  get topNToLLM(): number {
    return this.db.topNToLLM ?? parseInt(process.env.TOP_N_TO_LLM ?? '8', 10);
  }

  // ─── Faithfulness checker ─────────────────────────────────────────────────
  get faithfulnessCheckEnabled(): boolean {
    if (this.db.faithfulnessCheckEnabled != null) return this.db.faithfulnessCheckEnabled;
    return process.env.FAITHFULNESS_CHECK_ENABLED?.toLowerCase() === 'true';
  }

  get faithfulnessModel(): string {
    return this.db.faithfulnessModel ?? process.env.FAITHFULNESS_MODEL ?? 'gemini-2.5-flash';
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
  get scanPreprocessingEnabled(): boolean {
    if (this.db.scanPreprocessingEnabled != null) return this.db.scanPreprocessingEnabled;
    return process.env.SCAN_PREPROCESSING_ENABLED?.toLowerCase() !== 'false';
  }

  // ─── Model pricing ────────────────────────────────────────────────────────
  get modelPrices(): Record<string, { input: number; output: number }> | null {
    return this.db.modelPrices ?? null;
  }

  // ─── Validation ────────────────────────────────────────────────────────────

  validate(): void {
    this.logger.log('Environment validation passed');
  }
}
