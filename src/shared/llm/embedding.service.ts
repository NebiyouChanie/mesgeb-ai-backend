import { Injectable, Logger } from '@nestjs/common';
import { Embeddings } from '@langchain/core/embeddings';
import { GoogleGenerativeAIEmbeddings } from '@langchain/google-genai';
import { OpenAIEmbeddings } from '@langchain/openai';
import { OllamaEmbeddings } from '@langchain/ollama';
import OpenAI from 'openai';
import { AppConfigService } from '../../config/config.service';
import { EmbeddingModelIdentifier } from './model.types';

export interface EmbeddingUsage {
  totalTokens: number;
  /** 'api' = exact count from provider; 'estimate' = chars/4 approximation */
  source: 'api' | 'estimate';
}

export interface EmbeddingResult {
  vectors: number[][];
  usage: EmbeddingUsage;
}

@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);

  constructor(private readonly config: AppConfigService) {}

  /**
   * Returns an Embeddings instance for the given identifier.
   * Like LangchainService.getModel(), this is the only place
   * provider-specific classes are imported.
   */
  getEmbeddings(identifier: EmbeddingModelIdentifier): Embeddings {
    this.logger.debug(`Creating embeddings for model: ${identifier}`);

    switch (identifier) {
      case EmbeddingModelIdentifier.GEMINI_EMBEDDING_001:
      case EmbeddingModelIdentifier.GOOGLE_TEXT_004: {
        const apiKey = this.config.googleApiKey;
        if (!apiKey) {
          throw new Error('GOOGLE_API_KEY is required for Google embeddings');
        }
        return new GoogleGenerativeAIEmbeddings({
          model: identifier === EmbeddingModelIdentifier.GEMINI_EMBEDDING_001
            ? 'gemini-embedding-001'
            : 'text-embedding-004',
          apiKey,
        });
      }

      case EmbeddingModelIdentifier.OPENAI_SMALL:
      case EmbeddingModelIdentifier.OPENAI_LARGE: {
        const apiKey = this.config.openaiApiKey;
        if (!apiKey) {
          throw new Error('OPENAI_API_KEY is required for OpenAI embeddings');
        }
        return new OpenAIEmbeddings({
          model: identifier,
          apiKey,
        });
      }

      case EmbeddingModelIdentifier.OLLAMA_NOMIC: {
        return new OllamaEmbeddings({
          model: 'nomic-embed-text',
          baseUrl: this.config.ollamaBaseUrl,
        });
      }

      default:
        throw new Error(`Unknown embedding model: ${identifier}`);
    }
  }

  /**
   * Returns the default embeddings from the EMBEDDING_MODEL env var.
   */
  getDefaultEmbeddings(): Embeddings {
    const modelId = this.config.embeddingModel as EmbeddingModelIdentifier;
    return this.getEmbeddings(modelId);
  }

  /**
   * Convenience: embed a single string and return the vector.
   */
  async embedText(text: string, maxRetries = 3): Promise<number[]> {
    const modelId = this.config.embeddingModel;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const embeddings = this.getDefaultEmbeddings();

      this.logger.debug(
        `[SOURCE_TRACE] embedText: model=${modelId} inputLen=${text.length} attempt=${attempt}/${maxRetries} input="${text.slice(0, 80)}"`,
      );

      let vectors: number[][];
      try {
        vectors = await embeddings.embedDocuments([text]);
      } catch (err) {
        this.logger.warn(
          `embedText attempt ${attempt}/${maxRetries} threw — model=${modelId} error=${(err as Error).message}`,
        );
        if (attempt < maxRetries) {
          await this.sleep(1000 * attempt);
          continue;
        }
        throw err;
      }

      this.logger.debug(
        `[SOURCE_TRACE] embedText: API returned ${vectors.length} vector(s), first vector length=${vectors[0]?.length ?? 'undefined'}`,
      );

      if (vectors[0]?.length) {
        return vectors[0];
      }

      this.logger.warn(
        `embedText attempt ${attempt}/${maxRetries} returned empty vector — model=${modelId} inputLen=${text.length}`,
      );
      if (attempt < maxRetries) {
        await this.sleep(1000 * attempt);
      }
    }

    throw new Error(
      `Embedding API returned empty vector after ${maxRetries} retries (model=${modelId}, inputLen=${text.length}): "${text.slice(0, 80)}"`,
    );
  }

  /**
   * Convenience: embed multiple strings in one batch call.
   */
  async embedTexts(texts: string[]): Promise<number[][]> {
    const embeddings = this.getDefaultEmbeddings();
    return embeddings.embedDocuments(texts);
  }

  /**
   * Embeds multiple texts and returns vectors alongside token usage.
   *
   * - OpenAI models: exact token count from the API response.
   * - Google / Ollama models: character-based estimate (chars ÷ 4).
   *   Google's embedding API does not return usageMetadata in its response,
   *   so estimation is the best we can do without a separate tokeniser.
   */
  async embedTextsWithUsage(texts: string[]): Promise<EmbeddingResult> {
    const modelId = this.config.embeddingModel as EmbeddingModelIdentifier;

    if (
      modelId === EmbeddingModelIdentifier.OPENAI_SMALL ||
      modelId === EmbeddingModelIdentifier.OPENAI_LARGE
    ) {
      const apiKey = this.config.openaiApiKey;
      if (!apiKey) throw new Error('OPENAI_API_KEY is required for OpenAI embeddings');

      const client = new OpenAI({ apiKey });
      const response = await client.embeddings.create({
        model: modelId,
        input: texts,
      });

      return {
        vectors: response.data.map((d) => d.embedding),
        usage: { totalTokens: response.usage.total_tokens, source: 'api' },
      };
    }

    // Google and Ollama do not expose token usage in the embedding response —
    // fall back to LangChain + character estimation. Retry on empty vectors.
    const maxRetries = 3;
    const totalChars = texts.reduce((sum, t) => sum + t.length, 0);

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const embeddings = this.getDefaultEmbeddings();
      const vectors = await embeddings.embedDocuments(texts);

      const hasEmpty = vectors.some((v) => !v || v.length === 0);
      if (!hasEmpty) {
        return {
          vectors,
          usage: { totalTokens: Math.ceil(totalChars / 4), source: 'estimate' },
        };
      }

      const emptyCount = vectors.filter((v) => !v || v.length === 0).length;
      this.logger.warn(
        `embedTextsWithUsage attempt ${attempt}/${maxRetries}: ${emptyCount}/${vectors.length} empty vectors — retrying`,
      );

      if (attempt < maxRetries) {
        await this.sleep(1000 * attempt);
      }
    }

    // Last attempt failed — return what we have (embedder.service will log individual empties)
    const embeddings = this.getDefaultEmbeddings();
    const vectors = await embeddings.embedDocuments(texts);
    return {
      vectors,
      usage: { totalTokens: Math.ceil(totalChars / 4), source: 'estimate' },
    };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
