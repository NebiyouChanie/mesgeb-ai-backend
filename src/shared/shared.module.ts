import { Module } from '@nestjs/common';
import { LlmModule } from './llm/llm.module';
import { RerankerModule } from './reranker/reranker.module';
import { LangfuseModule } from './langfuse/langfuse.module';

@Module({
  imports: [LlmModule, RerankerModule, LangfuseModule],
  exports: [LlmModule, RerankerModule, LangfuseModule],
})
export class SharedModule {}
