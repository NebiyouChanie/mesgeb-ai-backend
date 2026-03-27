import { Module } from '@nestjs/common';
import { LangchainService } from './langchain.service';
import { EmbeddingService } from './embedding.service';

@Module({
  providers: [LangchainService, EmbeddingService],
  exports: [LangchainService, EmbeddingService],
})
export class LlmModule {}