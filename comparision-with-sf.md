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










  langrapg

   ---
  LangGraph RAG Agent Comparison

  Overview

  ┌─────────────────────┬──────────────────────┬─────────────────────────────────────┐
  │                     │ MVP (knowledge-mvp)  │      Murr Integration Platform      │
  ├─────────────────────┼──────────────────────┼─────────────────────────────────────┤
  │ Graph type          │ Single flat graph    │ Two nested graphs (outer + inner)   │
  ├─────────────────────┼──────────────────────┼─────────────────────────────────────┤
  │ RAG pattern         │ Fixed pipeline       │ ReAct agent loop                    │
  ├─────────────────────┼──────────────────────┼─────────────────────────────────────┤
  │ LLM calls per query │ 2 (grade + generate) │ 2–14+ (agent iterations + generate) │
  ├─────────────────────┼──────────────────────┼─────────────────────────────────────┤
  │ Agent has tools     │ No                   │ Yes — 8 tools                       │
  ├─────────────────────┼──────────────────────┼─────────────────────────────────────┤
  │ Conversation memory │ No                   │ Yes — DB-persisted across sessions  │
  └─────────────────────┴──────────────────────┴─────────────────────────────────────┘

  ---
  1. Graph Architecture

  MVP — One graph, four nodes, linear with one optional retry:

  embed → retrieve → grade → generate → END
                       ↑ retry (max 1) ↘

  Murr — Two nested graphs:

  [OUTER GRAPH]
  START → Generalist → ExecutionNode ↔ Generalist → END
                           │
                           ▼
                [INNER KNOWLEDGE GRAPH]
                START → agent → tools → agent → ... → answerGeneration → END
                           ↑___(loop up to 6 iterations)___↗

  The Generalist is a separate LLM that acts as a router — it decides which assistant sub-graph to delegate to. The Knowledge Graph is the inner
   RAG agent. Your MVP has no such routing layer.

  ---
  2. RAG Pattern — Pipeline vs ReAct

  This is the biggest architectural difference.

  MVP — Fixed pipeline:
  The flow is always: embed → retrieve → grade → generate. Every step always runs. The agent has no agency over what to search for or when to
  stop.

  Murr — ReAct loop:
  The agent decides what to do at each step. It can:
  - Search multiple times with different queries
  - Expand pages around a found chunk
  - Scan an entire document
  - List available documents first
  - Ask the user a clarifying question
  - Decide when it has enough information

  Agent thinks: "I need to search for procurement limits"
    → calls searchDocuments("procurement limits")
  Agent thinks: "Results look partial, let me search page context"
    → calls expandPages(chunkId)
  Agent thinks: "I have enough, I'm ready to answer"
    → calls readyToAnswer(isRelevant=true)
    → graph routes to answerGeneration

  The agent runs up to 6 iterations (maxIterations). On each iteration, the LLM sees all previous tool calls and results in its message history,
   so it can reason about what it's already found.

  ---
  3. Agent State

  MVP:
  interface AgentState {
    question: string;
    questionVector: number[];
    retrievedChunks: RetrievedChunk[];
    chunksAreRelevant: boolean;
    answer: string;
    sources: AnswerSource[];
    retryCount: number;
    docId?: string;
  }
  8 fields. Simple. One question → one answer.

  Murr:
  interface AgentKnowledgeState {
    messages: BaseMessage[];         // full conversation history
    toolArgs: KnowledgeToolArgs;     // from Generalist
    knowledgeSourceContext: ...;     // folders, tags, KC IDs
    savedDocumentChunks: [...];      // agent's memory (max 25 chunks)
    savedKnowledgeCollectionItems: [...]; // KC items in memory (max 10)
    retrievalBuffer: RetrievalBuffer;    // latest search results (ephemeral)
    availableDocuments: [...];       // from listAvailableDocuments tool
    loopState: { currentIteration, maxIterations, toolCallHistory };
    shouldGenerateAnswer: boolean;
    shouldRetrySearch: boolean;
    noInfoFound: boolean;
    answerType: 'with_citations' | 'metadata_only' | null;
    hitlQaPairs: HitlQaPair[];       // user clarifications via HITL
    finalAnswer: string;
    references: ChatReference[];
    // + V2-ready CRAG fields: gradeResult, refinedQuery, subQueryResults
  }
  20+ fields. The savedDocumentChunks is particularly important — the agent explicitly decides what to save to its memory by calling
  saveToMemory. It does not automatically use everything it retrieved.

  ---
  4. Retrieval

  MVP:
  // Pure vector search
  weaviate.search(questionVector, topK=5, docId?)
  // Returns flat DocumentChunk[]

  Murr:
  // Hybrid search (55% vector + 45% keyword)
  collection.query.hybrid(query, { vector, alpha: 0.55, fusionType: 'RelativeScore', limit: limit * 3 })
  // Returns ChildChunk[] → aggregated to ParentChunk[] (wider context)
  // + optional parallel DatasyncRetrievalService search
  // + optional Cohere reranking

  Key differences:

  ┌──────────────────┬──────────────────────┬───────────────────────────────────────────────────────────────┐
  │                  │         MVP          │                             Murr                              │
  ├──────────────────┼──────────────────────┼───────────────────────────────────────────────────────────────┤
  │ Search type      │ Pure vector          │ Hybrid (vector + keyword)                                     │
  ├──────────────────┼──────────────────────┼───────────────────────────────────────────────────────────────┤
  │ Collection       │ Single DocumentChunk │ ChildChunkCollection → fetch ParentChunkCollection            │
  ├──────────────────┼──────────────────────┼───────────────────────────────────────────────────────────────┤
  │ Context width    │ Chunk only           │ Parent chunk (full page)                                      │
  ├──────────────────┼──────────────────────┼───────────────────────────────────────────────────────────────┤
  │ Parallel sources │ No                   │ Yes (tenant + datasync)                                       │
  ├──────────────────┼──────────────────────┼───────────────────────────────────────────────────────────────┤
  │ Reranking        │ No                   │ Yes (Cohere, optional)                                        │
  ├──────────────────┼──────────────────────┼───────────────────────────────────────────────────────────────┤
  │ Filtering        │ docId only           │ Tags, folders, fileIds, machineNames, isPublic, tenant access │
  └──────────────────┴──────────────────────┴───────────────────────────────────────────────────────────────┘

  Hybrid search is important: pure vector search misses exact keyword matches (e.g., product codes, serial numbers, people's names). Hybrid
  catches both. alpha: 0.55 means 55% weight on vector similarity, 45% on keyword matching.

  ---
  5. Grading / Relevance Check

  MVP — Explicit grade node:
  LLM call → "relevant" or "not_relevant" → retry or proceed
  Simple, always runs, binary output.

  Murr — No active grade node. Instead, the agent uses a tool:
  readyToAnswer({ isRelevant: false })  // → sets shouldRetrySearch=true → loops back to agent
  readyToAnswer({ isRelevant: true })   // → routes to answerGeneration

  The difference: in the MVP, a separate LLM call grades the retrieved chunks. In Murr, the same agent LLM that did the searching decides if it
  has enough. It's implicit — the agent judges its own results through multi-turn reasoning, not a dedicated grader.

  Murr's state has gradeResult and refinedQuery fields for an explicit CRAG grader (same idea as your MVP) — but they're marked "V2-ready" and
  not yet active.

  ---
  6. Answer Generation

  MVP:
  // Simple: system prompt + all chunks as context
  llm.invoke([
    new SystemMessage(GENERATE_SYSTEM_PROMPT),
    new HumanMessage(buildGenerateUserMessage(question, retrievedChunks))
  ])
  Plain text answer with sources[] array.

  Murr:
  // Citation chain loaded from Langfuse (remotely managed prompt)
  buildCitationChain(systemPromptTemplate, llm)
  // Context formatted as XML-like tags
  buildKnowledgeContext(savedDocumentChunks, images, kcItems)
  // <docChunk chunkIndex="0" fileName="..." pageNumbers="3,4">...</docChunk>

  // LLM produces answer with inline citation markers: [doc_0], [kc_1], [img_2]
  // Post-processed to HTML:
  // [doc_0] → <sup class="sf-ref-chip" data-ref-type="doc" data-file-id="..." data-page-range="3">

  Key differences:

  ┌─────────────────┬──────────────────────────┬──────────────────────────────────────────────┐
  │                 │           MVP            │                     Murr                     │
  ├─────────────────┼──────────────────────────┼──────────────────────────────────────────────┤
  │ Prompt source   │ Hardcoded in code        │ Loaded from Langfuse (remotely editable)     │
  ├─────────────────┼──────────────────────────┼──────────────────────────────────────────────┤
  │ Context format  │ Numbered excerpts        │ XML-like <docChunk> tags                     │
  ├─────────────────┼──────────────────────────┼──────────────────────────────────────────────┤
  │ Citation format │ Separate sources[] array │ Inline HTML <sup> tags in the answer text    │
  ├─────────────────┼──────────────────────────┼──────────────────────────────────────────────┤
  │ Image citations │ Not supported            │ [img_X] → data-ref-type="img"                │
  ├─────────────────┼──────────────────────────┼──────────────────────────────────────────────┤
  │ KC citations    │ Not supported            │ [kc_X] → links to knowledge collection items │
  ├─────────────────┼──────────────────────────┼──────────────────────────────────────────────┤
  │ HITL Q&A        │ Not supported            │ Appended to user message before generation   │
  └─────────────────┴──────────────────────────┴──────────────────────────────────────────────┘

  ---
  7. Conversation Memory

  MVP — Stateless. Every question starts fresh with no knowledge of previous questions.

  Murr — Two levels:

  1. Cross-session history — loaded from MySQL chat_log table at the start of every request. The Generalist sees the full conversation history
  as messages: BaseMessage[].
  2. Within-turn agent memory — savedDocumentChunks persists across the agent's internal iterations. The agent explicitly saves results it wants
   to keep with the saveToMemory tool. Without calling saveToMemory, retrieved chunks stay in retrievalBuffer (ephemeral, overwritten on next
  search). This is the agent managing its own working memory.

  ---
  8. Tools

  MVP — No tools. Nodes are hardcoded steps.

  Murr — 8 tools the agent can call in any order:

  ┌─────────────────────────┬───────────────────────────────────────────────────────┐
  │          Tool           │                     What it does                      │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ searchDocuments         │ Hybrid search in tenant's document chunks             │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ expandPages             │ Fetch pages adjacent to a found chunk                 │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ searchWholeDocument     │ Scan every page of a specific file                    │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ searchCollection_<name> │ Search a specific knowledge collection                │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ listAvailableDocuments  │ Get list of all documents with metadata               │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ saveToMemory            │ Move buffer results to persistent agent memory        │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ readyToAnswer           │ Signal "I'm done researching, generate the answer"    │
  ├─────────────────────────┼───────────────────────────────────────────────────────┤
  │ askUser                 │ HITL — pause the graph and ask user for clarification │
  └─────────────────────────┴───────────────────────────────────────────────────────┘

  The askUser tool is notable — it pauses the LangGraph execution using a MySQL checkpointer, sends the question to the frontend via SSE, waits
  for the user to respond, then resumes the graph from exactly where it stopped.

  ---
  9. Streaming

  MVP — No streaming. Client waits for the full response.

  Murr — Full SSE streaming via chatChain.stream(). Custom events emitted:
  - STREAM_START — graph began
  - BLOCK_DELTA — partial text token
  - BLOCK_END — LLM finished generating
  - REFERENCES — citation objects
  - STREAM_END — everything done

  The client sees the answer appear word by word, like ChatGPT.

  ---
  Summary

  ┌─────────────────────┬───────────────────────┬────────────────────────────────────────────────┐
  │       Feature       │          MVP          │                      Murr                      │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Graph layers        │ 1 (single flat)       │ 2 (outer router + inner ReAct)                 │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Search strategy     │ Vector only           │ Hybrid vector + keyword                        │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Context width       │ Child chunk only      │ Parent chunk (full page)                       │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Agent iterations    │ Max 2 (1 retry)       │ Max 6 (multi-tool reasoning)                   │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Tools               │ None                  │ 8 tools                                        │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Conversation memory │ None                  │ DB-persisted, multi-session                    │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Grading             │ Explicit grade node   │ Implicit (agent self-judges via readyToAnswer) │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Citations           │ Plain sources[] array │ Inline HTML <sup> tags in answer text          │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Streaming           │ No                    │ Yes (SSE token streaming)                      │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ Prompt management   │ Hardcoded             │ Langfuse (remote, editable without deploy)     │
  ├─────────────────────┼───────────────────────┼────────────────────────────────────────────────┤
  │ HITL                │ No                    │ Yes (graph pause/resume via checkpointer)      │
  └─────────────────────┴───────────────────────┴────────────────────────────────────────────────┘

  Your MVP has the right skeleton — embed, retrieve, grade, generate. Murr has layered in everything that makes it production-grade: ReAct loop
  for multi-step reasoning, hybrid search for better recall, parent chunks for wider context, streaming for UX, conversation memory for
  multi-turn, and HITL for cases where the agent genuinely doesn't know what the user wants.













  /////tables
    ---
  document_access — who can access which file

  ┌─────────────────────┬───────────────────────────────────┬───────────────────────────────────────────────┐
  │        Field        │       MVP (document_access)       │ Integration Platform (document_tenant_access) │
  ├─────────────────────┼───────────────────────────────────┼───────────────────────────────────────────────┤
  │ id                  │ uuid PK                           │ uuid PK                                       │
  ├─────────────────────┼───────────────────────────────────┼───────────────────────────────────────────────┤
  │ fileId / documentId │ fileId (varchar)                  │ documentId (char 36)                          │
  ├─────────────────────┼───────────────────────────────────┼───────────────────────────────────────────────┤
  │ access key          │ role (string: 'hr', 'sales', ...) │ tenantId (uuid — the tenant org)              │
  ├─────────────────────┼───────────────────────────────────┼───────────────────────────────────────────────┤
  │ createdAt           │ —                                 │ createdAt                                     │
  ├─────────────────────┼───────────────────────────────────┼───────────────────────────────────────────────┤
  │ unique index        │ —                                 │ unique on (documentId, tenantId)              │
  └─────────────────────┴───────────────────────────────────┴───────────────────────────────────────────────┘

  Key difference: The platform grants access per tenant (org-level), the MVP grants access per role (department-level). The platform also has a unique index
   to prevent duplicate grants — the MVP is missing this.

  ---
  document_meta — file metadata

  ┌────────────────────────┬─────────────────────┬──────────────────────────────────────────────┐
  │         Field          │ MVP (document_meta) │    Integration Platform (document_entity)    │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ id                     │ uuid PK             │ uuid PK                                      │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ fileId                 │ unique varchar      │ fileId (char 36, FK to file table)           │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ filename / docName     │ filename            │ docName                                      │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ isPublic               │ boolean             │ — (no public flag; access always via tenant) │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ uploadedBy / createdBy │ uploadedBy (userId) │ createdBy (nullable)                         │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ createdAt              │ createdAt           │ createdAt + updatedAt                        │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ tenantId               │ —                   │ tenantId (multi-tenancy)                     │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ folder                 │ —                   │ folderId → DocumentFolderEntity              │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ tags                   │ —                   │ ManyToMany → DocumentTagEntity               │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ properties             │ —                   │ PropertiesNextDto (key-value pairs)          │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ folderSyncMapId        │ —                   │ cloud sync origin tracking                   │
  ├────────────────────────┼─────────────────────┼──────────────────────────────────────────────┤
  │ updatedBy              │ —                   │ updatedBy                                    │
  └────────────────────────┴─────────────────────┴──────────────────────────────────────────────┘

  ---
  chat_sessions / chat_conversation

  ┌──────────────────┬─────────────────────────────────────┬──────────────────────────────────────────┐
  │      Field       │         MVP (chat_sessions)         │ Integration Platform (chat_conversation) │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ id               │ uuid PK                             │ uuid PK                                  │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ userId           │ userId                              │ userId (varchar 36)                      │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ tenantId         │ —                                   │ tenantId (varchar 36)                    │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ sessionId        │ (is the PK)                         │ separate sessionId (varchar 49)          │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ title            │ title (default: 'New Conversation') │ title (text)                             │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ chatContext      │ —                                   │ chatContext (JSON — assistant config)    │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ isFeedbackExists │ —                                   │ isFeedbackExists (boolean)               │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ createdAt        │ createdAt                           │ createdAt                                │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ updatedAt        │ —                                   │ updatedAt                                │
  ├──────────────────┼─────────────────────────────────────┼──────────────────────────────────────────┤
  │ deletedAt        │ —                                   │ deletedAt (soft delete)                  │
  └──────────────────┴─────────────────────────────────────┴──────────────────────────────────────────┘

  ---
  chat_messages / chat_logs

  ┌──────────────────────┬─────────────────────┬─────────────────────────────────────────────┐
  │        Field         │ MVP (chat_messages) │      Integration Platform (chat_logs)       │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ id                   │ uuid PK             │ uuid PK                                     │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ sessionId            │ sessionId           │ sessionId (varchar 49)                      │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ userId               │ —                   │ userId (varchar 36)                         │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ tenantId             │ —                   │ tenantId (varchar 36)                       │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ role                 │ role ('human'|'ai') │ role ('human'|'ai', varchar 6)              │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ content              │ content (text)      │ content (text)                              │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ sources / references │ sources (JSON)      │ references (JSON — typed ChatReference[])   │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ idx                  │ —                   │ idx (int — message order within session)    │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ contentBlocks        │ —                   │ contentBlocks (JSON — rich UI blocks, HITL) │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ agentId              │ —                   │ agentId (which assistant handled it)        │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ imageFileIds         │ —                   │ imageFileIds (JSON — attached images)       │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ date                 │ —                   │ date (varchar 27 — ISO string)              │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ createdAt            │ createdAt           │ —                                           │
  ├──────────────────────┼─────────────────────┼─────────────────────────────────────────────┤
  │ updatedAt            │ —                   │ updatedAt                                   │
  └──────────────────────┴─────────────────────┴─────────────────────────────────────────────┘

  ---
  Summary — what the MVP is missing vs the platform

  ┌────────────────────────────────────────────────────────────┬───────────────────────────────────────────────────────────────┐
  │                            Gap                             │                            Impact                             │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ No unique index on (fileId, role) in document_access       │ Duplicate grants possible                                     │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ No updatedAt / deletedAt on sessions                       │ Can't soft-delete conversations                               │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ No tenantId anywhere                                       │ By design for single-company, but blocks future multi-tenancy │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ No message idx (order number)                              │ Pagination/ordering relies on createdAt only                  │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ No contentBlocks / agentId on messages                     │ No rich UI blocks, HITL, or multi-agent tracking              │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ No folder/tag system for documents                         │ Flat file list only                                           │
  ├────────────────────────────────────────────────────────────┼───────────────────────────────────────────────────────────────┤
  │ document_access grants by role (string) not by tenant UUID │ Different access model — not a gap, just a design choice      │
  └────────────────────────────────────────────────────────────┴───────────────────────────────────────────────────────────────┘
