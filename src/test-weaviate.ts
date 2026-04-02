import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WeaviateService } from './vectorstore/weaviate.service';

async function test() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const weaviate = app.get(WeaviateService);

  // Test 1: Insert a fake chunk
  console.log('\n--- Inserting test chunk ---');
  await weaviate.addChunks([{
    docId:      'test-doc-001',
    filename:   'test.pdf',
    content:    'The procurement policy requires three quotes for any purchase over 500 EUR.',
    pageNumber: 1,
    chunkIndex: 0,
    extractor:  'test',
    ingestedAt: new Date().toISOString(),
    vector:     Array(768).fill(0).map(() => Math.random() - 0.5),
  }]);
  console.log('Inserted successfully');

  // Test 2: Search
  console.log('\n--- Searching ---');
  const results = await weaviate.search(
    'procurement policy quotes',
    Array(768).fill(0).map(() => Math.random() - 0.5),
    3,
    ['test-doc-001'],
  );
  console.log('Search results count:', results.length);
  if (results[0]) {
    console.log('Top result content:', results[0].chunk.content);
    console.log('Score:', results[0].score);
  }

  // Test 3: List documents
  console.log('\n--- Listing documents ---');
  const docs = await weaviate.listDocuments();
  console.log('Documents:', docs);

  // Test 4: Delete
  console.log('\n--- Deleting test chunk ---');
  await weaviate.deleteByDocId('test-doc-001');
  const docsAfter = await weaviate.listDocuments();
  console.log('Documents after delete:', docsAfter);

  await app.close();
}

test().catch(console.error);
