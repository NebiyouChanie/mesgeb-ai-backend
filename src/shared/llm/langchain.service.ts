
import { Injectable, Logger } from '@nestjs/common';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { ChatDeepSeek } from '@langchain/deepseek';
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatOllama } from '@langchain/ollama';
import { AppConfigService } from '../../config/config.service';
import { ModelIdentifier, ProviderDeployment } from './model.types';
import { getModelEntry } from './model-registry';

@Injectable()
export class LangchainService {
  private readonly logger = new Logger(LangchainService.name);

  constructor(private readonly config: AppConfigService) {}

  /**
   * Returns a BaseChatModel for the given identifier.
   *
   * This is the ONLY place in the codebase where ChatOpenAI, ChatAnthropic,
   * ChatGoogleGenerativeAI etc. are imported and instantiated.
   * Every other service and node receives BaseChatModel — it does not know
   * or care which provider is behind it.
   */
  getModel(identifier: ModelIdentifier): BaseChatModel {
    const entry = getModelEntry(identifier);

    for (const deployment of entry.providers) {
      const model = this.tryCreateModel(deployment);
      if (model) {
        this.logger.debug(
          `Using provider "${deployment.provider}" for model "${identifier}"`,
        );
        return model;
      }
    }

    throw new Error(
      `No configured provider available for model: ${identifier}. ` +
      `Tried: ${entry.providers.map(p => p.provider).join(', ')}. ` +
      `Check your API keys in .env`,
    );
  }

  /**
   * Returns the default LLM from the LLM_MODEL env var.
   * Use this when you don't need to specify a specific model.
   */
  getDefaultModel(): BaseChatModel {
    const modelId = this.config.llmModel as ModelIdentifier;
    return this.getModel(modelId);
  }

  /**
   * Returns a vision-capable model for VLM document extraction.
   * Uses VLM_MODEL env var (defaults to gemini-2.0-flash).
   */
  getVisionModel(): BaseChatModel {
    const modelId = this.config.vlmModel as ModelIdentifier;
    return this.getModel(modelId);
  }

  private tryCreateModel(deployment: ProviderDeployment): BaseChatModel | null {
    switch (deployment.provider) {
      case 'google': {
        const apiKey = this.config.googleApiKey;
        if (!apiKey) return null;
        return new ChatGoogleGenerativeAI({
          model: deployment.deploymentName,
          apiKey,
          temperature: 0,   // 0 = deterministic, better for RAG
        });
      }

      case 'deepseek': {
        const apiKey = this.config.deepseekApiKey;
        if (!apiKey) return null;
        return new ChatDeepSeek({
          model: deployment.deploymentName,
          apiKey,
          temperature: 0,
        });
      }

      case 'openai': {
        const apiKey = this.config.openaiApiKey;
        if (!apiKey) return null;
        return new ChatOpenAI({
          model: deployment.deploymentName,
          apiKey,
          temperature: 0,
        });
      }

      case 'anthropic': {
        const apiKey = this.config.anthropicApiKey;
        if (!apiKey) return null;
        return new ChatAnthropic({
          model: deployment.deploymentName,
          apiKey,
          temperature: 0,
        });
      }

      case 'ollama': {
        // Ollama runs locally — no API key needed
        return new ChatOllama({
          model: deployment.deploymentName,
          baseUrl: this.config.ollamaBaseUrl,
          temperature: 0,
        });
      }

      default:
        return null;
    }
  }
}
