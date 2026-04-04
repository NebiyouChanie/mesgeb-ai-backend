import { Module } from '@nestjs/common';
import { LlmModule } from './llm/llm.module';
import { RerankerModule } from './reranker/reranker.module';

@Module({
  imports: [LlmModule, RerankerModule],
  exports: [LlmModule, RerankerModule],
})
export class SharedModule {}
