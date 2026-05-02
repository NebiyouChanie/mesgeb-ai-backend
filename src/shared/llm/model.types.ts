/**
 * Symbolic identifiers for LLM models.
 * These are internal names — the actual API model strings are in the registry.
 */
export enum ModelIdentifier {
  // Google Gemma — open-source, free quota (works when Gemini free tier is unavailable)
  GEMMA_3_4B = 'gemma-3-4b',

  // Google Gemini (may require billing in some regions)
  GEMINI_2_0_FLASH = 'gemini-2.0-flash',
  GEMINI_2_5_FLASH = 'gemini-2.5-flash',
  GEMINI_2_5_PRO   = 'gemini-2.5-pro',
  /** Gemini API preview (Google AI / Vertex); id must match provider docs */
  GEMINI_3_FLASH_PREVIEW = 'gemini-3-flash-preview',
  GEMINI_3_1_FLASH_IMAGE_PREVIEW = 'gemini-3.1-flash-image-preview',

  // Deepseek
  DEEPSEEK_V4_PRO = 'deepseek-v4-pro',
  DEEPSEEK_CHAT = 'deepseek-chat',

  // OpenAI (paid)
  GPT_4O_MINI = 'gpt-4o-mini',
  GPT_4O      = 'gpt-4o',

  // Anthropic (paid)
  CLAUDE_HAIKU  = 'claude-haiku',
  CLAUDE_SONNET = 'claude-sonnet',

  // Local via Ollama (free, no internet)
  OLLAMA_LLAMA3   = 'ollama-llama3',
  OLLAMA_MISTRAL  = 'ollama-mistral',
}

/**
 * Symbolic identifiers for embedding models.
 */
export enum EmbeddingModelIdentifier {
  // Google — works with same GOOGLE_API_KEY
  GEMINI_EMBEDDING_001 = 'gemini-embedding-001',  // newer, better
  GOOGLE_TEXT_004      = 'text-embedding-004',    // older fallback

  // OpenAI (paid)
  OPENAI_SMALL = 'text-embedding-3-small',
  OPENAI_LARGE = 'text-embedding-3-large',

  // Local via Ollama (free, no internet)
  OLLAMA_NOMIC = 'ollama-nomic-embed',
}

export type LlmProvider = 'google' | 'openai' | 'anthropic' | 'ollama' | 'deepseek';
export type EmbeddingProvider = 'google' | 'openai' | 'ollama';

export interface ProviderDeployment {
  provider: LlmProvider;
  /** The actual model string sent to the provider API */
  deploymentName: string;
}

export interface ModelCapabilities {
  /** Can analyze images */
  vision: boolean;
  /** Optimized for speed over quality */
  fast: boolean;
}

export interface ModelRegistryEntry {
  identifier: ModelIdentifier;
  label: string;
  /**
   * Ordered by priority.
   * First provider whose API key is configured will be used.
   * This allows fallback: e.g., try Google first, fall back to OpenAI.
   */
  providers: ProviderDeployment[];
  capabilities: ModelCapabilities;
}
