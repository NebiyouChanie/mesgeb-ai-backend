import { Injectable, Logger } from '@nestjs/common';
import { Embeddings } from '@langchain/core/embeddings';
import { GoogleGenerativeAIEmbeddings } from '@langchain/google-genai';
import { OpenAIEmbeddings } from '@langchain/openai';
import { OllamaEmbeddings } from '@langchain/ollama';
import { AppConfigService } from '../../config/config.service';
import { EmbeddingModelIdentifier } from './model.types';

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
  async embedText(text: string): Promise<number[]> {
    const embeddings = this.getDefaultEmbeddings();
    const vectors = await embeddings.embedDocuments([text]);
    if (!vectors[0]?.length) {
      throw new Error(`Embedding API returned empty vector for input: "${text.slice(0, 80)}"`);
    }
    return vectors[0];
  }

  /**
   * Convenience: embed multiple strings in one batch call.
   */
  async embedTexts(texts: string[]): Promise<number[][]> {
    const embeddings = this.getDefaultEmbeddings();
    return embeddings.embedDocuments(texts);
  }
}
