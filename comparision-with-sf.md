*** ModelIdentifier***

  ---
  1. Where it lives

  ┌──────────┬──────────────────────────────────────────────────┬───────────────────────────────────┐
  │          │                   This project                   │             Your MVP              │
  ├──────────┼──────────────────────────────────────────────────┼───────────────────────────────────┤
  │ Location │ libs/api-interfaces/src/models/llm.ts            │ src/shared/llm/model.types.ts     │
  ├──────────┼──────────────────────────────────────────────────┼───────────────────────────────────┤
  │ Why      │ Shared lib — frontend AND backend both import it │ Single app — only backend uses it │
  └──────────┴──────────────────────────────────────────────────┴───────────────────────────────────┘

  In this project the enum is in a shared library because the frontend needs to know available models too (to show a model selector UI). In your
   MVP there's no frontend, so keeping it inside the backend is fine.

  ---
  2. The enum values

  ┌────────────┬──────────────────────────────────────────────────────┬─────────────────────────┐
  │            │                     This project                     │        Your MVP         │
  ├────────────┼──────────────────────────────────────────────────────┼─────────────────────────┤
  │ Values     │ actual API strings ('gpt-4o-mini', 'gemini-2.5-pro') │ also actual API strings │
  ├────────────┼──────────────────────────────────────────────────────┼─────────────────────────┤
  │ Difference │ None — same approach                                 │                         │
  └────────────┴──────────────────────────────────────────────────────┴─────────────────────────┘

  ---
  3. What's attached to the enum

  This is the biggest difference:

  This project has LlmSelection — model + reasoning bundled together:
  interface LlmSelection {
    model: ModelIdentifier;
    reasoningEffort: 'off' | 'low' | 'high';  // for o1, claude thinking, etc.
  }

  Your MVP doesn't have this — you don't need reasoning control yet.

  ---
  4. LlmInfoDto — this project exposes model metadata to the frontend

  interface LlmInfoDto {
    identifier: ModelIdentifier;
    label: string;
    isEUServer: boolean;        // GDPR compliance flag
    isFastLlm: boolean;
    isVisionModel: boolean;
    supportsReasoning: boolean;
    providerGroup: LlmProviderGroup;
  }

  Your MVP has similar info inside ModelRegistryEntry but it never leaves the backend. This project serializes it and sends it to the frontend
  so users can pick a model in the UI.

  ---
  Summary

  Your MVP setup is a simplified but structurally identical version of this project's approach. The core pattern is the same. What this project
  adds on top are things driven by real product needs: UI model selection, GDPR/EU server awareness, and reasoning effort control — none of
  which you need yet.








 ---
  Ingestion Pipeline Comparison

  Overview

  ┌──────────────┬─────────────────────────┬───────────────────────────────────────┐
  │  Dimension   │   MVP (knowledge-mvp)   │       Murr Integration Platform       │
  ├──────────────┼─────────────────────────┼───────────────────────────────────────┤
  │ Architecture │ Synchronous, in-request │ Async, DB-queued scheduler            │
  ├──────────────┼─────────────────────────┼───────────────────────────────────────┤
  │ Complexity   │ Simple, single-service  │ Enterprise, multi-tenant, distributed │
  ├──────────────┼─────────────────────────┼───────────────────────────────────────┤
  │ Purpose      │ Learning / prototyping  │ Production product                    │
  └──────────────┴─────────────────────────┴───────────────────────────────────────┘

  ---
  1. Pipeline Trigger & Flow

  MVP — The HTTP request blocks until the whole pipeline finishes:
  POST /ingest → save file → extract → clean → chunk → embed → store → respond

  Murr — The HTTP request just enqueues the job and returns immediately. A separate scheduler (every 5 seconds) picks up jobs with distributed
  DB locking:
  POST /ingest → DB row created → respond immediately
                      ↓
  [scheduler, every 5s] claim job (advisory lock) → extract → chunk → embed → store

  Key difference: Murr never blocks the HTTP layer. Large PDFs can take minutes — the client doesn't wait.

  ---
  2. Extractors

  ┌───────────────────────────┬───────────────────────────────────┬──────────────────────────────────────────────────────────────────┐
  │          Aspect           │                MVP                │                               Murr                               │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ PDF (text)                │ pdf-parse (home-built)            │ Unstructured, VLM, AzureDocIntel, Marker (4 options)             │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ PDF (scanned)             │ Not supported yet (Phase 8)       │ VLM, AzureDocIntel, Unstructured with HiRes strategy             │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Images (PNG/JPEG)         │ Not supported                     │ ImageProcessor → Vision LLM describes the image                  │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Word / Excel / PowerPoint │ Not supported                     │ All processors support these                                     │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Table handling            │ Plain text pass-through           │ Dual chunks: structural HTML + LLM summary                       │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Image handling in docs    │ Not supported                     │ Images are extracted, described by LLM, uploaded to file service │
  ├───────────────────────────┼───────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Extractor selection       │ Factory picks first match by MIME │ Factory picks by priority: Image → AzureDocIntel → fallback      │
  └───────────────────────────┴───────────────────────────────────┴──────────────────────────────────────────────────────────────────┘

  Key difference: Murr has 5 different extraction backends and uses LLM vision models to understand tables and images. Your MVP treats
  everything as plain text.

  ---
  3. Chunking

  ┌─────────────────┬────────────────────────────────┬──────────────────────────────────────────────────────────────────────┐
  │     Aspect      │              MVP               │                                 Murr                                 │
  ├─────────────────┼────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
  │ Strategy        │ Flat chunks                    │ Two-level hierarchy: parent + child                                  │
  ├─────────────────┼────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
  │ Algorithm       │ RecursiveCharacterTextSplitter │ RecursiveCharacterTextSplitter (same!)                               │
  ├─────────────────┼────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
  │ Chunk size      │ 800 chars, 150 overlap         │ Target 500 tokens (≈ 2000 chars), 0 overlap                          │
  ├─────────────────┼────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
  │ Content types   │ Text only                      │ Text chunks, Table chunks (structural + summary), Image chunks       │
  ├─────────────────┼────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
  │ Post-processing │ None                           │ Aggregation (merge small chunks), Validation (force-split oversized) │
  ├─────────────────┼────────────────────────────────┼──────────────────────────────────────────────────────────────────────┤
  │ Parallelism     │ Sequential, page by page       │ 5 pages concurrently                                                 │
  └─────────────────┴────────────────────────────────┴──────────────────────────────────────────────────────────────────────┘

  Parent/child explained: Murr stores the full page as a "parent" chunk (not vectorized, not searchable). It then cuts fine-grained "child"
  chunks from it. At search time, you find the child, then fetch its parent for wider context. Your MVP skips the parent layer entirely — just
  flat children.

  ---
  4. Embedding

  ┌────────────────────┬──────────────────────────────────────┬───────────────────────────────────────────────────────────────────────┐
  │       Aspect       │                 MVP                  │                                 Murr                                  │
  ├────────────────────┼──────────────────────────────────────┼───────────────────────────────────────────────────────────────────────┤
  │ Provider           │ Google Gemini (gemini-embedding-001) │ Azure OpenAI (text-embedding-3-large)                                 │
  ├────────────────────┼──────────────────────────────────────┼───────────────────────────────────────────────────────────────────────┤
  │ Batch size         │ 50 chunks                            │ 200 chunks                                                            │
  ├────────────────────┼──────────────────────────────────────┼───────────────────────────────────────────────────────────────────────┤
  │ What gets embedded │ Raw chunk text                       │ Content:<text>\nMetadata:\nFile Name:...\nMachine Names:...\nTags:... │
  ├────────────────────┼──────────────────────────────────────┼───────────────────────────────────────────────────────────────────────┤
  │ Max input length   │ No limit (API handles it)            │ 20,000 chars (truncates above this)                                   │
  ├────────────────────┼──────────────────────────────────────┼───────────────────────────────────────────────────────────────────────┤
  │ Metadata embedding │ No                                   │ Yes — separate embedding for document metadata collection             │
  └────────────────────┴──────────────────────────────────────┴───────────────────────────────────────────────────────────────────────┘

  Key difference: Murr embeds the chunk text together with file metadata. This means searching for "pump maintenance" can find a chunk from a
  file tagged with pump even if the word doesn't appear in the chunk text.

  ---
  5. Storage (Weaviate)

  ┌───────────────────┬──────────────────────────────────────────────────┬──────────────────────────────────────────────────────────────────┐
  │      Aspect       │                       MVP                        │                               Murr                               │
  ├───────────────────┼──────────────────────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Collections       │ 1 (DocumentChunk)                                │ 3 (ParentChunk, ChildChunk, DocumentMetadata)                    │
  ├───────────────────┼──────────────────────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Multi-tenancy     │ No                                               │ Yes — every tenant gets isolated shards                          │
  ├───────────────────┼──────────────────────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Vectorized        │ Yes, every chunk                                 │ Only ChildChunk is vectorized                                    │
  ├───────────────────┼──────────────────────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Schema            │ docId, filename, content, pageNumber,            │ Rich schema with fileId, parentChunkId, tags, machineNames,      │
  │                   │ chunkIndex, extractor, ingestedAt                │ chunkType, containsImages, isPublic                              │
  ├───────────────────┼──────────────────────────────────────────────────┼──────────────────────────────────────────────────────────────────┤
  │ Re-ingestion      │ No                                               │ Yes — deletes all 3 collections for the file before reprocessing │
  │ cleanup           │                                                  │                                                                  │
  └───────────────────┴──────────────────────────────────────────────────┴──────────────────────────────────────────────────────────────────┘

  ---
  6. Error Handling & Reliability

  ┌──────────────────────┬───────────────────────────┬────────────────────────────────────────────────────────────────┐
  │        Aspect        │            MVP            │                              Murr                              │
  ├──────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────────────┤
  │ Retry on failure     │ None                      │ Up to 3 retries per page, with exponential backoff             │
  ├──────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────────────┤
  │ Partial success      │ Pipeline fails entirely   │ File reaches COMPLETED_WITH_ERRORS; failed pages tracked in DB │
  ├──────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────────────┤
  │ Checkpoint recovery  │ None                      │ Failed pages save rawMarkdown — rechunking skips re-extraction │
  ├──────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────────────┤
  │ Abort / cancellation │ Not possible once started │ AbortController per job, cancellable at any step               │
  ├──────────────────────┼───────────────────────────┼────────────────────────────────────────────────────────────────┤
  │ Stale job recovery   │ Not needed (sync)         │ Stuck jobs reset after configurable timeout                    │
  └──────────────────────┴───────────────────────────┴────────────────────────────────────────────────────────────────┘

  ---
  7. Observability

  ┌──────────────────┬────────────────┬──────────────────────────────────────────────────────────────────────────┐
  │      Aspect      │      MVP       │                                   Murr                                   │
  ├──────────────────┼────────────────┼──────────────────────────────────────────────────────────────────────────┤
  │ Logging          │ NestJS Logger  │ NestJS Logger + FileLogService (DB-backed status log)                    │
  ├──────────────────┼────────────────┼──────────────────────────────────────────────────────────────────────────┤
  │ Tracing          │ None           │ Langfuse traces with spans per stage (extraction, chunking, embedding)   │
  ├──────────────────┼────────────────┼──────────────────────────────────────────────────────────────────────────┤
  │ Webhooks         │ None           │ WebhookCommunicationService reports failed ingestion to external systems │
  ├──────────────────┼────────────────┼──────────────────────────────────────────────────────────────────────────┤
  │ Queue visibility │ Not applicable │ Priority queue with SLA-based boost, queryable per tenant                │
  └──────────────────┴────────────────┴──────────────────────────────────────────────────────────────────────────┘

  ---
  Summary

  Your MVP has the same conceptual skeleton as Murr — extract, clean, chunk, embed, store — but Murr has layered in production concerns that
  don't make sense in an MVP:

  - Async queue because files are large and ingestion takes time
  - Multiple processors because different document types need different extraction strategies
  - Parent/child hierarchy because retrieval quality is better when you search small chunks but return large context
  - Multi-tenancy because it's a SaaS product
  - Retry + checkpoints because production systems fail and you can't lose a partially-ingested 200-page document

  For your MVP, these are intentionally excluded. The core data flow is identical.