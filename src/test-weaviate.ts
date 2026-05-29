import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { WeaviateService } from './vectorstore/weaviate.service';

async function test() {
  const app = await NestFactory.createApplicationContext(AppModule);
  const weaviate = app.get(WeaviateService);

  const fakeVector = Array(768).fill(0).map(() => Math.random() - 0.5);
  const testOrgId = '_test_org';

  // Test 1: Insert a parent + child pair
  console.log('\n--- Inserting test parent/child chunks ---');
  await weaviate.addParentAndChildChunks(
    testOrgId,
    'test-doc-001',
    'test.pdf',
    [{ content: 'The procurement policy requires three quotes for any purchase over 500 EUR. Additional context about the procurement process goes here.', chunkIndex: 0, pageNumber: 1, pageEnd: 1 }],
    [{ content: 'The procurement policy requires three quotes for any purchase over 500 EUR.', chunkIndex: 0, parentChunkIndex: 0, pageNumber: 1, vector: fakeVector }],
    'test',
    new Date().toISOString(),
  );
  console.log('Inserted successfully');

  // Test 2: Search
  console.log('\n--- Searching ---');
  const results = await weaviate.search(
    testOrgId,
    'procurement policy quotes',
    fakeVector,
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
  const docs = await weaviate.listDocuments(testOrgId);
  console.log('Documents:', docs);

  // Test 4: Delete
  console.log('\n--- Deleting test chunk ---');
  await weaviate.deleteByDocId(testOrgId, 'test-doc-001');
  const docsAfter = await weaviate.listDocuments(testOrgId);
  console.log('Documents after delete:', docsAfter);

  await app.close();
}

test().catch(console.error);
