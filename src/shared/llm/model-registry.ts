import { ModelIdentifier, ModelRegistryEntry } from './model.types';

// Note: gemma-3-4b-it is Google's open-source model with a separate free quota
// It works even when gemini-2.0-flash free tier is unavailable in your region

/**
 * Central registry mapping model identifiers to their provider deployments.
 *
 * To add a new model: add an entry here.
 * To add a new provider for an existing model: add it to the providers array.
 * Nothing else in the codebase needs to change.
 */
export const MODEL_REGISTRY: Record<ModelIdentifier, ModelRegistryEntry> = {

  // ─── Google Gemma (open-source, free quota — use this if Gemini is unavailable) ─
  [ModelIdentifier.GEMMA_3_4B]: {
    identifier: ModelIdentifier.GEMMA_3_4B,
    label: 'Gemma 3 4B (local via Google)',
    providers: [
      { provider: 'google', deploymentName: 'gemma-3-4b-it' },
    ],
    capabilities: { vision: false, fast: true },
  },

  // ─── Google Gemini ───────────────────────────────────────────────────────
  [ModelIdentifier.GEMINI_2_0_FLASH]: {
    identifier: ModelIdentifier.GEMINI_2_0_FLASH,
    label: 'Gemini 2.5 Flash',
    providers: [
      { provider: 'google', deploymentName: 'gemini-2.5-flash' },
    ],
    capabilities: { vision: true, fast: true },
  },

  [ModelIdentifier.GEMINI_2_5_FLASH]: {
    identifier: ModelIdentifier.GEMINI_2_5_FLASH,
    label: 'Gemini 2.5 Flash',
    providers: [
      { provider: 'google', deploymentName: 'gemini-2.5-flash' },
    ],
    capabilities: { vision: true, fast: true },
  },

  [ModelIdentifier.GEMINI_2_5_PRO]: {
    identifier: ModelIdentifier.GEMINI_2_5_PRO,
    label: 'Gemini 2.5 Pro',
    providers: [
      { provider: 'google', deploymentName: 'gemini-2.5-pro' },
    ],
    capabilities: { vision: true, fast: false },
  },

  [ModelIdentifier.GEMINI_3_FLASH_PREVIEW]: {
    identifier: ModelIdentifier.GEMINI_3_FLASH_PREVIEW,
    label: 'Gemini 3 Flash (preview)',
    providers: [
      { provider: 'google', deploymentName: 'gemini-3-flash-preview' },
    ],
    capabilities: { vision: true, fast: true },
  },

  [ModelIdentifier.GEMINI_3_1_FLASH_IMAGE_PREVIEW]: {
    identifier: ModelIdentifier.GEMINI_3_1_FLASH_IMAGE_PREVIEW,
    label: 'Gemini 3.1 Flash Image (preview)',
    providers: [
      { provider: 'google', deploymentName: 'gemini-3.1-flash-image-preview' },
    ],
    capabilities: { vision: true, fast: true },
  },

  // ─── Deepseek ───────────────────────────────────────────────────────────
  [ModelIdentifier.DEEPSEEK_V4_PRO]: {
    identifier: ModelIdentifier.DEEPSEEK_V4_PRO,
    label: 'Deepseek V4 Pro',
    providers: [
      { provider: 'deepseek', deploymentName: 'deepseek-chat' },
    ],
    capabilities: { vision: false, fast: false },
  },
  [ModelIdentifier.DEEPSEEK_CHAT]: {
    identifier: ModelIdentifier.DEEPSEEK_CHAT,
    label: 'Deepseek Chat',
    providers: [
      { provider: 'deepseek', deploymentName: 'deepseek-chat' },
    ],
    capabilities: { vision: false, fast: false },
   },

  // ─── OpenAI ──────────────────────────────────────────────────────────────
  [ModelIdentifier.GPT_4O_MINI]: {
    identifier: ModelIdentifier.GPT_4O_MINI,
    label: 'GPT-4o Mini',
    providers: [
      { provider: 'openai', deploymentName: 'gpt-4o-mini' },
    ],
    capabilities: { vision: false, fast: true },
  },

  [ModelIdentifier.GPT_4O]: {
    identifier: ModelIdentifier.GPT_4O,
    label: 'GPT-4o',
    providers: [
      { provider: 'openai', deploymentName: 'gpt-4o' },
    ],
    capabilities: { vision: true, fast: false },
  },

  // ─── Anthropic ───────────────────────────────────────────────────────────
  [ModelIdentifier.CLAUDE_HAIKU]: {
    identifier: ModelIdentifier.CLAUDE_HAIKU,
    label: 'Claude Haiku',
    providers: [
      { provider: 'anthropic', deploymentName: 'claude-haiku-4-5-20251001' },
    ],
    capabilities: { vision: false, fast: true },
  },

  [ModelIdentifier.CLAUDE_SONNET]: {
    identifier: ModelIdentifier.CLAUDE_SONNET,
    label: 'Claude Sonnet',
    providers: [
      { provider: 'anthropic', deploymentName: 'claude-sonnet-4-5-20250929' },
    ],
    capabilities: { vision: true, fast: false },
  },

  // ─── Local (Ollama) ──────────────────────────────────────────────────────
  [ModelIdentifier.OLLAMA_LLAMA3]: {
    identifier: ModelIdentifier.OLLAMA_LLAMA3,
    label: 'Llama 3.2 (local)',
    providers: [
      { provider: 'ollama', deploymentName: 'llama3.2' },
    ],
    capabilities: { vision: false, fast: true },
  },

  [ModelIdentifier.OLLAMA_MISTRAL]: {
    identifier: ModelIdentifier.OLLAMA_MISTRAL,
    label: 'Mistral (local)',
    providers: [
      { provider: 'ollama', deploymentName: 'mistral' },
    ],
    capabilities: { vision: false, fast: true },
  },
};

export function getModelEntry(id: ModelIdentifier): ModelRegistryEntry {
  const entry = MODEL_REGISTRY[id];
  if (!entry) {
    throw new Error(`Unknown model identifier: ${id}`);
  }
  return entry;
}