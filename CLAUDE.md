# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Prerequisites: Docker must be running for Qdrant
docker compose up -d qdrant

# Backend (root directory)
npm run dev                          # Start API server (port 3000, ts-node-dev with auto-reload)
npm run build                        # TypeScript compile to dist/
npm test                             # All tests (Jest, --runInBand)
npm run test:unit                    # Unit tests only
npm run test:e2e                     # E2E tests only
npm run ingest -- data/raw/chat.txt  # Ingest a WhatsApp .txt export via CLI
npm run queries                      # Run ground-truth test queries

# Frontend (client/ directory)
cd client && npm run dev             # Vite dev server
cd client && npm run build           # Production build
cd client && npm run lint            # ESLint
```

## Architecture

This is a RAG pipeline for WhatsApp group chat exports. Two main data flows:

### Ingest Pipeline (`src/pipeline/ingestPipeline.ts`)
`parse → clean → chunk → entity discovery (LLM) → extract entities/topics → embed → upsert Qdrant → rebuild BM25`

- **Parser** (`src/parser/`): Regex-based WhatsApp .txt parser, handles multi-line messages and auto-detects date format (DD/MM vs MM/DD)
- **Chunker** (`src/chunker/timeWindowChunker.ts`): 2-hour time windows with message count bounds and overlap
- **Entity Discovery** (`src/extractor/entityDiscovery.ts`): LLM call (Haiku) on sample chunks to auto-discover domain entities/topics per chat — stored per chatId
- **Entity Extraction** (`src/extractor/entityExtractor.ts`): Dictionary-based NER using discovered entities
- **Embedder** (`src/indexer/embedder.ts`): OpenAI text-embedding-3-small (1536 dims)
- **Qdrant** (`src/indexer/qdrantClient.ts`): Vector store with payload indexes on array fields (uses `MatchAny` filter)
- **BM25** (`src/retriever/bm25Index.ts`): Per-chatId BM25 index using wink-bm25-text-search v3, LRU-cached

### Query Pipeline (`src/pipeline/queryPipeline.ts`)
`parse query → hybrid search (chatId-scoped) → assemble context → build prompts → Claude generate`

- **Query Parser** (`src/retriever/queryParser.ts`): Extracts entities/dates/intent from natural language query
- **Hybrid Retriever** (`src/retriever/hybridRetriever.ts`): Vector (α=0.7) + BM25 (α=0.3) score fusion, min-max normalized
- **Claude Client** (`src/generator/claudeClient.ts`): Uses `tool_use` with `tool_choice: forced` to guarantee structured JSON output, validated with Zod

### Multi-tenancy
All data is scoped by `chatId` (derived from source filename). Qdrant filters, BM25 indexes, and entity configs are all per-chat.

### API Routes
All routes under `/api/v1/`:
- `POST /ingest` — async file upload (returns jobId, poll with `GET /ingest/:jobId`)
- `POST /query` — `{ query, chatId, topK?, filterProject?, filterSender? }`
- `GET /chats` — list ingested chats
- `GET /health` — health check

### Frontend (`client/`)
React + Vite SPA. Components: FileUpload (with job polling), ChatInterface, HealthBadge. Calls backend API via `client/src/api.ts`.

## Key Conventions

- `config.ts` is the single source for all settings — environment variables with typed defaults
- wink-bm25-text-search v3 API: must call `defineConfig()` before `definePrepTasks()`
- BM25 search returns `[docId, score]` tuples (not objects)
- Chunk text format: `[YYYY-MM-DD HH:MM] Sender: content` — this format is what the LLM sees for citation
- Tests use placeholder API keys via `tests/setup.ts` — no real API calls in unit tests
- Ingest jobs are in-memory (Map) with 1-hour TTL cleanup
- Claude uses `temperature: 0` and a `sanitizeToolInput` function to handle occasional XML tag leakage in tool outputs
