import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { LangchainService } from './shared/llm/langchain.service';
import { EmbeddingService } from './shared/llm/embedding.service';
import { HumanMessage } from '@langchain/core/messages';

async function test() {
  const app = await NestFactory.createApplicationContext(AppModule);

  const llm = app.get(LangchainService);
  const embedder = app.get(EmbeddingService);

  // Test 1: LLM call
  console.log('\n--- Testing LLM ---');
  const model = llm.getDefaultModel();  // reads LLM_MODEL from .env
  const response = await model.invoke([
    new HumanMessage('Say hello in one sentence'),
  ]);
  console.log('LLM response:', response.content);

  // Test 2: Embeddings
  console.log('\n--- Testing Embeddings ---');
  const vector = await embedder.embedText('Hello world');
  console.log('Embedding dimensions:', vector.length);
  console.log('First 5 values:', vector.slice(0, 5));

  await app.close();
}

test().catch(console.error);