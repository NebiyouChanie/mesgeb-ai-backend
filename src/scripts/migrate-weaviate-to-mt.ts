/**
 * Migration script: Weaviate single-tenant (v2) → multi-tenant (v3)
 *
 * Reads all objects from old collections (via v2 HTTP/GraphQL API),
 * then inserts them into the new multi-tenant collections under
 * the correct orgId tenant (looked up from MySQL).
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register src/scripts/migrate-weaviate-to-mt.ts
 *
 * Prerequisites:
 *   - Old v2 collections still exist in Weaviate (not yet dropped)
 *   - New v3 multi-tenant collections created by app startup
 *   - MySQL has orgId backfilled on all documents
 */

import 'dotenv/config';
import { DataSource } from 'typeorm';
import { DocumentEntity } from '../documents/entities/document.entity';

const OLD_PARENT = 'Doc_parent_chunks';
const OLD_CHILD  = 'Doc_child_chunks';
const OLD_DOCS   = 'Doc_documents';

// New collections have the same names — multi-tenancy is the difference.
// We'll read from old via raw HTTP (v2 style) and write to new via v3 client.

const WEAVIATE_HOST = process.env.WEAVIATE_HOST ?? 'localhost';
const WEAVIATE_PORT = process.env.WEAVIATE_PORT ?? '8080';
const BASE_URL = `http://${WEAVIATE_HOST}:${WEAVIATE_PORT}`;

const DEFAULT_TENANT = '_default';

// ── MySQL connection ─────────────────────────────────────────────────────────

async function getDocOrgMap(): Promise<Map<string, string>> {
  const ds = new DataSource({
    type: 'mysql',
    host: process.env.DB_HOST ?? 'localhost',
    port: parseInt(process.env.DB_PORT ?? '3306', 10),
    username: process.env.DB_USER ?? 'knowledge',
    password: process.env.DB_PASSWORD ?? 'knowledge',
    database: process.env.DB_NAME ?? 'knowledge_mvp',
    entities: [DocumentEntity],
    synchronize: false,
  });

  await ds.initialize();
  const docs = await ds.getRepository(DocumentEntity).find({
    select: ['weaviateDocId', 'orgId'],
    where: { ingestionStatus: 'ingested' },
  });
  await ds.destroy();

  const map = new Map<string, string>();
  for (const doc of docs) {
    if (doc.weaviateDocId) {
      map.set(doc.weaviateDocId, doc.orgId ?? DEFAULT_TENANT);
    }
  }
  console.log(`Loaded ${map.size} docId→orgId mappings from MySQL`);
  return map;
}

// ── Read from old collections via REST (v2-compatible) ───────────────────────

interface WeaviateObject {
  id: string;
  class: string;
  properties: Record<string, any>;
  vector?: number[];
}

async function fetchAllObjects(className: string): Promise<WeaviateObject[]> {
  const objects: WeaviateObject[] = [];
  let offset = 0;
  const limit = 100;

  while (true) {
    const url = `${BASE_URL}/v1/objects?class=${className}&limit=${limit}&offset=${offset}&include=vector`;
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`Failed to fetch ${className} at offset ${offset}: ${res.status}`);
      break;
    }
    const data = await res.json();
    const batch = data.objects ?? [];
    if (batch.length === 0) break;
    objects.push(...batch);
    offset += batch.length;
    if (batch.length < limit) break;
  }

  console.log(`Fetched ${objects.length} objects from old ${className}`);
  return objects;
}

// ── Write to new multi-tenant collections via v3 client ─────────────────────

async function main() {
  // Dynamic import of weaviate-client (ESM-compatible)
  const weaviate = await import('weaviate-client');

  const docOrgMap = await getDocOrgMap();

  // Connect v3 client
  const client = await weaviate.default.connectToLocal({
    host: WEAVIATE_HOST,
    port: parseInt(WEAVIATE_PORT, 10),
    grpcPort: parseInt(process.env.WEAVIATE_GRPC_PORT ?? '50051', 10),
  });

  console.log('Connected to Weaviate v3 client');

  // Check existing collections
  const existingCollections = await client.collections.listAll();
  const collectionNames = existingCollections.map((c) => c.name);
  console.log('Existing collections:', collectionNames);

  // ── Step 1: Read all old data via REST (works regardless of multi-tenancy) ─
  console.log('\n── Step 1: Reading old data via REST API ──');
  const oldParents = await fetchAllObjects(OLD_PARENT);
  const oldChildren = await fetchAllObjects(OLD_CHILD);
  const oldDocs = await fetchAllObjects(OLD_DOCS);

  if (oldParents.length === 0 && oldChildren.length === 0 && oldDocs.length === 0) {
    console.log('No data to migrate. Exiting.');
    client.close();
    return;
  }

  // ── Step 2: Drop old collections and recreate with multi-tenancy ──────────
  console.log('\n── Step 2: Dropping old collections and recreating with multi-tenancy ──');
  const { dataType, vectors: vectorsConfig } = weaviate;

  for (const name of [OLD_PARENT, OLD_CHILD, OLD_DOCS]) {
    if (collectionNames.includes(name)) {
      await client.collections.delete(name);
      console.log(`  Dropped ${name}`);
    }
  }

  await client.collections.create({
    name: OLD_PARENT,
    vectorizers: vectorsConfig.none(),
    multiTenancy: { enabled: true, autoTenantCreation: true, autoTenantActivation: true },
    properties: [
      { name: 'docId',       dataType: dataType.TEXT },
      { name: 'filename',    dataType: dataType.TEXT },
      { name: 'content',     dataType: dataType.TEXT },
      { name: 'pageNumber',  dataType: dataType.INT },
      { name: 'pageEnd',     dataType: dataType.INT },
      { name: 'chunkIndex',  dataType: dataType.INT },
      { name: 'extractor',   dataType: dataType.TEXT },
      { name: 'ingestedAt',  dataType: dataType.DATE },
    ],
  } as any);
  console.log(`  Created ${OLD_PARENT} with multi-tenancy`);

  await client.collections.create({
    name: OLD_CHILD,
    vectorizers: vectorsConfig.none(),
    multiTenancy: { enabled: true, autoTenantCreation: true, autoTenantActivation: true },
    properties: [
      { name: 'docId',            dataType: dataType.TEXT },
      { name: 'parentChunkId',    dataType: dataType.TEXT },
      { name: 'content',          dataType: dataType.TEXT },
      { name: 'pageNumber',       dataType: dataType.INT },
      { name: 'chunkIndex',       dataType: dataType.INT },
      { name: 'parentChunkIndex', dataType: dataType.INT },
    ],
  } as any);
  console.log(`  Created ${OLD_CHILD} with multi-tenancy`);

  await client.collections.create({
    name: OLD_DOCS,
    vectorizers: vectorsConfig.none(),
    multiTenancy: { enabled: true, autoTenantCreation: true, autoTenantActivation: true },
    properties: [
      { name: 'docId',            dataType: dataType.TEXT },
      { name: 'docName',          dataType: dataType.TEXT },
      { name: 'description',      dataType: dataType.TEXT },
      { name: 'tags',             dataType: dataType.TEXT_ARRAY },
      { name: 'documentType',     dataType: dataType.TEXT },
      { name: 'detectedLanguage', dataType: dataType.TEXT },
      { name: 'userId',           dataType: dataType.TEXT },
      { name: 'isPublic',         dataType: dataType.BOOLEAN },
      { name: 'allowedRoles',     dataType: dataType.TEXT_ARRAY },
      { name: 'ingestedAt',       dataType: dataType.DATE },
    ],
  } as any);
  console.log(`  Created ${OLD_DOCS} with multi-tenancy`);

  // ── Step 3: Group by tenant ────────────────────────────────────────────────
  function getTenant(docId: string): string {
    return docOrgMap.get(docId) ?? DEFAULT_TENANT;
  }

  // Group objects by tenant
  const parentsByTenant = new Map<string, WeaviateObject[]>();
  for (const obj of oldParents) {
    const tenant = getTenant(obj.properties.docId);
    if (!parentsByTenant.has(tenant)) parentsByTenant.set(tenant, []);
    parentsByTenant.get(tenant)!.push(obj);
  }

  const childrenByTenant = new Map<string, WeaviateObject[]>();
  for (const obj of oldChildren) {
    const tenant = getTenant(obj.properties.docId);
    if (!childrenByTenant.has(tenant)) childrenByTenant.set(tenant, []);
    childrenByTenant.get(tenant)!.push(obj);
  }

  const docsByTenant = new Map<string, WeaviateObject[]>();
  for (const obj of oldDocs) {
    const tenant = getTenant(obj.properties.docId);
    if (!docsByTenant.has(tenant)) docsByTenant.set(tenant, []);
    docsByTenant.get(tenant)!.push(obj);
  }

  const allTenants = new Set([
    ...parentsByTenant.keys(),
    ...childrenByTenant.keys(),
    ...docsByTenant.keys(),
  ]);
  console.log(`Data spans ${allTenants.size} tenant(s):`, [...allTenants]);

  // ── Step 4: Ensure tenants exist and insert data ──────────────────────────
  const BATCH_SIZE = 100;

  for (const tenantId of allTenants) {
    console.log(`\n── Migrating tenant: ${tenantId} ──`);

    // Ensure tenant exists on all collections
    for (const collName of [OLD_PARENT, OLD_CHILD, OLD_DOCS]) {
      const coll = client.collections.get(collName);
      const existing = await coll.tenants.getByName(tenantId);
      if (!existing) {
        await coll.tenants.create({ name: tenantId });
        console.log(`  Created tenant ${tenantId} on ${collName}`);
      }
    }

    // Insert parents
    const parents = parentsByTenant.get(tenantId) ?? [];
    if (parents.length > 0) {
      const parentColl = client.collections.get(OLD_PARENT).withTenant(tenantId);
      for (let i = 0; i < parents.length; i += BATCH_SIZE) {
        const batch = parents.slice(i, i + BATCH_SIZE).map((obj) => ({
          id: obj.id,
          properties: obj.properties,
          // Parents have no vectors (vectorizer: none, empty vector)
        }));
        const res = await parentColl.data.insertMany(batch as any);
        if (res.hasErrors) {
          console.error(`  Parent insert errors:`, JSON.stringify(res.errors).slice(0, 500));
        }
      }
      console.log(`  Inserted ${parents.length} parent chunks`);
    }

    // Insert children (with vectors)
    const children = childrenByTenant.get(tenantId) ?? [];
    if (children.length > 0) {
      const childColl = client.collections.get(OLD_CHILD).withTenant(tenantId);
      for (let i = 0; i < children.length; i += BATCH_SIZE) {
        const batch = children.slice(i, i + BATCH_SIZE).map((obj) => ({
          id: obj.id,
          properties: obj.properties,
          vectors: obj.vector,
        }));
        const res = await childColl.data.insertMany(batch as any);
        if (res.hasErrors) {
          console.error(`  Child insert errors:`, JSON.stringify(res.errors).slice(0, 500));
        }
      }
      console.log(`  Inserted ${children.length} child chunks`);
    }

    // Insert document metadata (with vectors)
    const docs = docsByTenant.get(tenantId) ?? [];
    if (docs.length > 0) {
      const docColl = client.collections.get(OLD_DOCS).withTenant(tenantId);
      for (let i = 0; i < docs.length; i += BATCH_SIZE) {
        const batch = docs.slice(i, i + BATCH_SIZE).map((obj) => ({
          id: obj.id,
          properties: obj.properties,
          vectors: obj.vector,
        }));
        const res = await docColl.data.insertMany(batch as any);
        if (res.hasErrors) {
          console.error(`  Doc metadata insert errors:`, JSON.stringify(res.errors).slice(0, 500));
        }
      }
      console.log(`  Inserted ${docs.length} document metadata entries`);
    }
  }

  console.log('\n── Migration complete ──');
  console.log('Summary:');
  console.log(`  Parents:  ${oldParents.length} objects across ${parentsByTenant.size} tenant(s)`);
  console.log(`  Children: ${oldChildren.length} objects across ${childrenByTenant.size} tenant(s)`);
  console.log(`  Docs:     ${oldDocs.length} objects across ${docsByTenant.size} tenant(s)`);
  console.log('\nNext steps:');
  console.log('  1. Verify data in Weaviate (use wvsee or test queries)');
  console.log('  2. Old single-tenant data is still in the collections');
  console.log('     (multi-tenant and non-tenant data can coexist briefly)');
  console.log('  3. Once verified, the old non-tenant data can be cleaned up');

  client.close();
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
