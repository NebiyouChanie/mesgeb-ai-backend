# Mezgeb AI — Backend API

**Mezgeb AI** (መዝገብ AI) is an intelligent legal document knowledge base built for Ethiopian organizations. It uses a Retrieval-Augmented Generation (RAG) pipeline to ingest, understand, and answer questions about legal documents — in both Amharic and English.

This repository contains the **NestJS backend** that powers the ingestion pipeline, agentic chat, document management, and multi-tenant organization system.

---

## What is Mezgeb AI?

Ethiopian legal professionals deal with thousands of documents — court decisions, proclamations, regulations, contracts — often scanned, in Amharic, and poorly digitized. Mezgeb AI aims to make this knowledge searchable and conversational.

Users upload documents, the system ingests and indexes them, and then they can ask questions in natural language. The AI retrieves relevant sections, cites its sources with page numbers, and can even generate formatted reports and letters.

---

## Key Functionalities

### RAG Ingestion Pipeline
- **Multi-format support**: PDF, Word (DOCX), TXT, Markdown, and scanned images (PNG/JPEG)
- **VLM-based OCR**: Uses Google Gemini Vision for extracting text from scanned documents
- **Fidel correction**: Normalizes Amharic character variants (e.g., ሀ/ሐ/ኀ) to improve search consistency
- **Structure-aware chunking**: Detects Ethiopian legal document boundaries — case numbers (`የመ/ቁ`), article headers (`አንቀጽ`) — to split documents at meaningful points instead of arbitrary character counts
- **Two-level chunking**: Parent chunks (larger, used as LLM context) and child chunks (smaller, vectorized for search), linked together so retrieval is precise but context is rich
- **Embedding**: Configurable providers — Google, OpenAI, or local Ollama

### Agentic Chat (LangGraph)
- **Multi-turn conversations** with persistent session history
- **Tool-based architecture** — the LLM decides when to search, generate reports, create charts, or draft documents
- **Available tools**:
  - `search_documents` — hybrid search (BM25 + vector) with child-to-parent retrieval
  - `generate_report` — multi-section document synthesis
  - `plot_chart` — data visualization (line, bar, pie charts)
  - `draft_document` — structured document generation for DOCX export
  - `draft_letter` — formal letter generation with organization letterhead
  - `find_document` — metadata-based document lookup
  - `final_answer` — conclude with inline citations
- **Streaming SSE** responses for real-time token display
- **Cohere multilingual reranking** for better Amharic/English mixed-language retrieval
- **Faithfulness checking** — optional LLM-as-judge to verify answers against retrieved sources

### Document Management
- Hierarchical folder structure
- Metadata: tags, description, document type, language, date
- Ingestion status tracking with progress percentage
- Soft delete with cleanup

### Multi-Tenancy & Access Control
- **Clerk authentication** with organization support
- Role-based permissions (admin, member, viewer)
- Department-scoped document access
- Per-tenant Weaviate isolation
- Usage tracking and credit-based billing

### Human-in-the-Loop (HITL) Review
- Review queue for documents that need human verification
- Page-level transcription review and correction
- Approve or reject ingested content

### Document Export
- Generate formatted DOCX files from chat-drafted content
- Organization-branded letterhead (logo, contact info, colors)
- Support for Ethiopian calendar dates

### Observability
- **Langfuse** integration for LLM call logging, token tracking, and cost analysis
- Source tracing logs for debugging the retrieval pipeline

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | NestJS 11, TypeScript 5.7 |
| LLM Orchestration | LangChain, LangGraph |
| LLM Providers | OpenAI, Google Gemini, Anthropic Claude, DeepSeek, Ollama |
| Vector Store | Weaviate 1.27 (multi-tenant, hybrid search) |
| Database | MySQL 8.0 via TypeORM |
| Embeddings | Google, OpenAI, or Ollama (configurable) |
| Reranking | Cohere multilingual reranker |
| OCR/Vision | Google Gemini Vision, Unstructured API, Azure Document Intelligence |
| Auth | Clerk |
| Observability | Langfuse |
| Document Processing | pdf-parse, pdf2pic, docx, mammoth, sharp |
| Testing | Jest, Supertest |

---

## Project Structure

```
src/
├── agent/                 # LangGraph agentic chat
│   ├── graph/             # State machine, nodes, tools
│   │   └── tools/         # search, report, chart, draft, letter tools
│   ├── agent.service.ts
│   └── agent.controller.ts
├── ingestion/             # RAG ingestion pipeline
│   ├── ingestion.service.ts
│   ├── chunker.service.ts        # Structure-aware chunking
│   ├── embedder.service.ts
│   └── fidel-correction.service.ts
├── vectorstore/           # Weaviate integration
│   └── weaviate.service.ts
├── chat/                  # Chat sessions, messages, ratings
├── documents/             # Document CRUD and folder management
├── files/                 # File storage and retrieval
├── auth/                  # Clerk middleware, permissions, rate limiting
├── organizations/         # Multi-tenant org management
├── shared/                # LLM providers, embeddings, reranker, Langfuse
├── config/                # Environment validation and runtime config
├── system-admin/          # System-wide settings and tenant management
├── hitl/                  # Human-in-the-loop review workflows
├── query/                 # Search query endpoint
├── transcription/         # Audio transcription
├── compliance/            # Compliance/audit features
├── templates/             # Document template types
└── usage/                 # Usage tracking and billing
```

---

## Getting Started

### Prerequisites
- Node.js 18+
- MySQL 8.0
- Weaviate instance
- At least one LLM API key (Google, OpenAI, Anthropic, or DeepSeek)

### Setup

1. Clone the repo and install dependencies:
   ```bash
   npm install
   ```

2. Copy the environment template and configure:
   ```bash
   cp .env.example .env
   ```

3. Start infrastructure with Docker:
   ```bash
   docker-compose up -d
   ```
   This starts MySQL, Weaviate, PHPMyAdmin, and a Weaviate visualizer.

4. Run the development server:
   ```bash
   npm run start:dev
   ```

### Key Environment Variables

| Variable | Description |
|----------|-------------|
| `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | MySQL connection |
| `WEAVIATE_HOST`, `WEAVIATE_PORT` | Weaviate connection |
| `GOOGLE_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | LLM provider keys |
| `LLM_MODEL` | Model to use (default: `gemma-3-4b`) |
| `EMBEDDING_MODEL` | Embedding model (default: `gemini-embedding-001`) |
| `COHERE_API_KEY` | For multilingual reranking (optional) |
| `CLERK_SECRET_KEY` | Authentication |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | Observability (optional) |

See `.env.example` for the full list.

---

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/chat` | Start a chat turn |
| `GET` | `/chat/:sessionId/stream` | SSE stream for responses |
| `POST` | `/ingest` | Upload and ingest a document |
| `GET` | `/documents` | List documents |
| `POST` | `/query` | Execute a search query |
| `GET` | `/sessions` | List chat sessions |
| `GET` | `/health` | Health check |

See the controllers in `src/` for the full API surface.
