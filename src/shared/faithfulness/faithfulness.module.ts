import { Module } from '@nestjs/common';
import { FaithfulnessCheckerService } from './faithfulness-checker.service';
import { LlmModule } from '../llm/llm.module';
import { LangfuseModule } from '../langfuse/langfuse.module';

@Module({
  imports: [LlmModule, LangfuseModule],
  providers: [FaithfulnessCheckerService],
  exports: [FaithfulnessCheckerService],
})
export class FaithfulnessModule {}
