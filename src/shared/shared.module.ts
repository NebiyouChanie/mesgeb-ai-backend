import { Module } from '@nestjs/common';
import { LlmModule } from './llm/llm.module';
import { RerankerModule } from './reranker/reranker.module';
import { LangfuseModule } from './langfuse/langfuse.module';
import { FaithfulnessModule } from './faithfulness/faithfulness.module';

@Module({
  imports: [LlmModule, RerankerModule, LangfuseModule, FaithfulnessModule],
  exports: [LlmModule, RerankerModule, LangfuseModule, FaithfulnessModule],
})
export class SharedModule {}
