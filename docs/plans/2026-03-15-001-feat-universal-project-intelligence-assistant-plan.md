---
title: Universal Project Intelligence Assistant
type: feat
status: completed
date: 2026-03-15
origin: docs/brainstorms/2026-03-15-universal-project-intelligence-brainstorm.md
deepened: 2026-03-15
---

# feat: Universal Project Intelligence Assistant

## Enhancement Summary

**Deepened on:** 2026-03-15
**Research agents:** 12 parallel agents (best practices × 3, architecture, performance, security, TypeScript, simplicity, data integrity, Qdrant docs, pattern recognition, agent-native)

### Key Improvements Added by Research
1. **Use Claude tool_use (`tool_choice: forced`) instead of JSON parsing** — eliminates the entire class of malformed-JSON failures at the LLM boundary
2. **Deterministic chunk IDs are a blocker** — `uuidv4()` in the chunker must be fixed before any other work; without it, re-ingest creates duplicates
3. **Web search must run PRE-generation for MARKET intent** — not post-generation; avoids a second LLM call and makes the summary accurate the first time
4. **Digest chunks: batch per day** (not per day×topic) — reduces O(days×topics) LLM calls to O(days); keep as opt-in feature
5. **BM25IndexManager with LRU eviction** — not a bare module Map; cap at 25 chatIds (~150 MB)

### Security Alert — Act Before Implementing
> **`src/generator/claudeClient.ts:19` leaks both API keys on EVERY query** via `console.log('Initializing Anthropic client with model:', config)`. Fix this line before any other work.

### Simplifications Applied (from code-simplicity-reviewer)
- **Merged `deal_blockers` into `open_issues`** via `is_blocker: boolean` — fewer schema types, less LLM classification ambiguity
- **Dropped `constraints` as a top-level field** — redirected to `current_state.key_facts`
- **Async ingest kept** (agent-native reviewer overruled simplicity: CEO's agent needs non-blocking ingest)
- **Phase 5 (digest chunks) kept as opt-in** (ENABLE_DIGEST_CHUNKS=false default) — simplify to per-day batching

---

## Overview

Transform the WhatsApp Chat RAG system from a hardcoded KCPL BOP tender tracker into a domain-agnostic project intelligence assistant for CEO/executive use. The system must accept any WhatsApp group chat, auto-discover its domain and entities, and answer natural-language queries about project state, blockers, timelines, ownership, and market context — with grounded citations from the chat.

**Primary persona:** CEO / upper management querying WhatsApp group chats about projects they oversee.

**Origin:** (see brainstorm: docs/brainstorms/2026-03-15-universal-project-intelligence-brainstorm.md)

---

## Problem Statement

The current system has domain coupling concentrated in 4 files:
- `src/extractor/dictionaries.ts` — hardcoded KCPL project/company dictionaries
- `src/generator/promptBuilder.ts` — KCPL-specific `SYSTEM_PROMPT` constant
- `src/generator/types.ts` — tender-centric Zod schema (`TenderInfoSchema`, `AnswerResponseSchema`)
- `src/extractor/topicTagger.ts` / `entityExtractor.ts` — BOP-specific topics and INR-only monetary regex

The pipeline, chunker, retriever, embedder, and Claude client are already domain-agnostic and require minimal changes.

**Pre-existing bugs to fix before Stage 2:**
- `src/chunker/timeWindowChunker.ts` — chunk IDs are `uuidv4()` (random), causing duplicates on re-ingest
- `src/generator/claudeClient.ts:19` — API keys leaked via `console.log`
- `src/retriever/bm25Index.ts` — `loadIndexState()` is dead code; both branches rebuild anyway
- `src/retriever/hybridRetriever.ts` — dead `normalize` function (lines 53–64); `Math.min/max(...spread)` should use `reduce`
- `src/retriever/queryParser.ts:74,90` — hardcoded year `2025`

---

## Proposed Solution

Six coordinated changes, implemented in dependency order:

0. **Multi-chat isolation** — add `chatId` to all Qdrant payloads and queries; async ingest with job polling; per-chatId BM25 isolation
1. **Replace hardcoded dictionaries** with per-chat auto-discovered entity config (LLM-based) + optional user-provided context
2. **Replace tender Zod schema** with universal `ProjectStateSchema`; use Claude tool_use for reliable JSON
3. **Replace hardcoded SYSTEM_PROMPT** with a dynamic template that injects per-chat entity context
4. **Add topic thread segmentation** to chunking (new `topicThread` Qdrant payload field)
5. **Add conditional web search enrichment** — triggered PRE-generation for MARKET intent
6. **Digest chunks (opt-in)** — daily LLM summaries for high-level queries; off by default

---

## Architecture

### Updated Ingest Pipeline

```
parse → timeWindowChunk → [NEW] autoDiscoverEntities (LLM, haiku, 20-30 sample chunks)
      → tagEntities (injected config) → [NEW] assignTopicThreads
      → [OPT] generateDigestChunks (batched per day, ENABLE_DIGEST_CHUNKS=false)
      → embed → indexToQdrant (with chatId in every payload)
      → buildBM25IndexForChat (chatId-scoped scrollAll)
```

### Updated Query Pipeline

```
loadEntityConfig(chatId) → parseQuery → [OPT] webSearch if MARKET intent detected
      → hybridSearch (chatId mandatory filter + topicThread filter)
      → assembleContext → buildDynamicPrompt → generateAnswer via tool_use (Claude)
      → returnResponse
```

> **Intent detection is free:** The `intent` field in the output schema causes Claude to self-classify during the tool_use call. No separate step needed.
>
> **Web search is PRE-generation:** For `MARKET` intent queries, web search runs before the Claude call so the summary accurately reflects both chat and web context in a single LLM call.

---

## Implementation Phases

### Pre-Phase: Bug Fixes (Do First)

These are existing bugs that must be fixed before Stage 2 work begins:

**a. Fix deterministic chunk IDs** (`src/chunker/timeWindowChunker.ts`):

```typescript
import { createHash } from 'crypto';

function deterministicChunkId(
  sourceFile: string,
  startTimestamp: Date,
  endTimestamp: Date,
  messageCount: number
): string {
  const input = `${sourceFile}|${startTimestamp.toISOString()}|${endTimestamp.toISOString()}|${messageCount}`;
  const hash = createHash('sha256').update(input).digest('hex');
  // Format as UUID for Qdrant compatibility
  return `${hash.slice(0,8)}-${hash.slice(8,12)}-${hash.slice(12,16)}-${hash.slice(16,20)}-${hash.slice(20,32)}`;
}
```

> **Why `sourceFile + timestamps + messageCount` not content hash:** Content hashing breaks idempotency if text format changes (e.g., adding a timestamp prefix). Time-window boundaries are stable for the same file across re-ingests.

**b. Fix API key leak** (`src/generator/claudeClient.ts:19`):
```typescript
// Remove: console.log('Initializing Anthropic client with model:', config);
// Replace with: console.log('[Claude] Using model:', config.claudeModel);
```

**c. Remove dead code:**
- `src/retriever/bm25Index.ts` — remove the `loadIndexState()` branch; always rebuild
- `src/retriever/hybridRetriever.ts` — remove dead `normalize` function (lines 53–64)
- `src/extractor/topicTagger.ts` — remove dead `extractBidResults()` export

**d. Fix `normalizeScores` spread vulnerability** (`src/retriever/hybridRetriever.ts`):
```typescript
// Before (crashes if scores.length > 65536):
const min = Math.min(...scores, 0);
// After (safe):
const min = scores.reduce((m, v) => Math.min(m, v), 0);
```

**e. Fix hardcoded year** (`src/retriever/queryParser.ts:74,90`):
```typescript
// Before: defaultYear = 2025
// After:
const defaultYear = new Date().getFullYear();
```

---

### Phase 0: Multi-Chat Isolation (Critical Foundation)

> **Why this must come first:** Without `chatId` isolation, ingesting 2+ chats makes all queries return mixed results. The BM25 index and Qdrant collection are currently global singletons.

**0a. Add `chatId` to Qdrant schema** (`src/indexer/schema.ts`):

```typescript
// Add to PAYLOAD_FIELDS
chatId: 'chatId',   // keyword index — sha256(sourceFileName)
```

Add the payload index in `createCollection()`:
```typescript
await qdrant.createPayloadIndex(COLLECTION_NAME, {
  field_name: PAYLOAD_FIELDS.chatId,
  field_schema: 'keyword',
  wait: true,
});
```

> **Qdrant best practice:** Single collection + mandatory `chatId` filter is the official recommendation for multi-tenancy. Separate collections per chat are operationally expensive.

**0b. Add `chatId` to all Qdrant payloads and make it mandatory in searches** (`src/indexer/qdrantClient.ts`):

```typescript
// searchByVector must require chatId — not optional
export async function searchByVector(
  queryVector: number[],
  chatId: string,   // mandatory — not optional
  filter?: object,
  limit: number = 20
): Promise<...> {
  const tenantClause = { key: PAYLOAD_FIELDS.chatId, match: { value: chatId } };
  const mergedFilter = filter
    ? { must: [tenantClause, ...((filter as any).must ?? [filter])] }
    : { must: [tenantClause] };
  // ...
}
```

**0c. Scoped `scrollAll` for BM25** (`src/indexer/qdrantClient.ts`):

```typescript
// Add chatId filter + field selection to scrollAll
export async function scrollAllForChat(chatId: string): Promise<ChunkPayload[]> {
  // filter: { must: [{ key: 'chatId', match: { value: chatId } }] }
  // with_payload: ['text', 'chunkId', 'chunkType']  // only needed fields
  // with_vector: false
  // limit: 500  // larger page size than current 100 for efficiency
}
```

**0d. BM25IndexManager with LRU eviction** (`src/retriever/bm25Index.ts`):

```typescript
import { LRUCache } from 'lru-cache';  // add dependency

interface BM25Index {
  search(query: string, limit: number): Array<[docId: string, score: number]>;
  addDocument(id: string, text: string): void;
  consolidate(): void;
}

// LRU cache: max 25 chatIds (~150 MB heap), evict least recently used
const bm25Cache = new LRUCache<string, { index: BM25Index; chunkIds: string[] }>({
  max: 25,
});

// In-flight rebuild mutex: prevents thundering herd on cache miss
const inFlightBuilds = new Map<string, Promise<void>>();

export async function buildBM25IndexForChat(chatId: string): Promise<void> {
  // If already building, await the in-flight promise
  const existing = inFlightBuilds.get(chatId);
  if (existing) return existing;

  const buildPromise = (async () => {
    const chunks = await scrollAllForChat(chatId);
    const engine = createWinkBM25Engine();
    const chunkIds: string[] = [];
    chunks.forEach((c, i) => { engine.addDoc({ text: c.text }, i); chunkIds.push(c.chunkId); });
    engine.consolidate();
    bm25Cache.set(chatId, { index: engine, chunkIds });
  })();

  inFlightBuilds.set(chatId, buildPromise);
  try {
    await buildPromise;
  } finally {
    inFlightBuilds.delete(chatId);
  }
}

export async function searchBM25ForChat(
  query: string,
  chatId: string,
  topK = 20
): Promise<BM25SearchResult[]> {
  if (!bm25Cache.has(chatId)) await buildBM25IndexForChat(chatId);
  const cached = bm25Cache.get(chatId)!;
  const results: Array<[number, number]> = cached.index.search(query, topK);
  return results.map(([docId, score]) => ({ chunkId: cached.chunkIds[docId] ?? '', score }))
    .filter(r => r.chunkId !== '');
}

// Warm all known chatIds at startup (parallel, concurrency 4)
export async function warmBM25Cache(): Promise<void> {
  const chatIds = await getDistinctChatIds();
  await Promise.all(chatIds.map((id, i) =>
    new Promise<void>(res => setTimeout(() => buildBM25IndexForChat(id).then(res), i * 200))
  ));
}
```

> **Memory estimate:** ~5 MB per chatId × 25 slots = ~125 MB. LRU evicts cold chatIds automatically.

**0e. Add `chatId` to query API** (`src/routes/query.ts`, `src/pipeline/queryPipeline.ts`):

```typescript
// POST /query
{
  "query": "...",
  "chatId": "...",     // required when multiple chats exist; optional for single-chat use
  "topK": 15,
  ...
}
```

**0f. Wire `filterSender` to Qdrant** (`src/retriever/hybridRetriever.ts`):
- `filterSender` has been in `QueryOptions` since Stage 1 but never applied to `buildQdrantFilter()`. Add it as a `MatchAny` filter on the `senders` payload field.

**0g. Async ingest with job polling** (`src/routes/ingest.ts`, new `src/pipeline/types.ts`):

```typescript
// src/pipeline/types.ts
export type IngestPhase = 'PENDING' | 'PARSING' | 'CHUNKING' | 'ENTITY_DISCOVERY' |
  'TOPIC_THREADING' | 'EMBEDDING' | 'INDEXING' | 'BM25_BUILD' | 'COMPLETE' | 'FAILED';

export interface IngestJob {
  jobId: string;
  chatId: string;
  status: IngestPhase;
  progress: number;     // 0-100
  result?: IngestResult;
  error?: string;
  createdAt: number;
  updatedAt: number;
}
```

```typescript
// POST /ingest → returns immediately
res.status(202).json({ jobId, chatId });
setImmediate(() => runIngestJob(jobId, chatId, filePath, onProgress));

// GET /ingest/:jobId → poll for status
```

> **setImmediate not worker threads:** The ingest pipeline is almost entirely I/O-bound (OpenAI API, Qdrant). `setImmediate` fires after the response flush and yields at every `await`. Worker threads are only needed for CPU-bound synchronous work.

**0h. Add `GET /chats` endpoint** (`src/routes/chats.ts`):

```typescript
// Derived from Qdrant facet — no separate persistence needed
// Scroll distinct chatIds from PAYLOAD_FIELDS.sourceFile
GET /chats → [{ chatId, sourceFile, chunksIndexed, dateFrom, dateTo }]
```

**Acceptance criteria:**
- [ ] Ingest Chat A and Chat B; query with `chatId=A` returns only Chat A results
- [ ] `GET /chats` returns both chats
- [ ] `POST /ingest` returns `{ jobId, chatId }` immediately (< 200ms)
- [ ] `GET /ingest/:jobId` reflects live ingest progress
- [ ] BM25 results scoped to the queried `chatId` (LRU cache, no global engine)
- [ ] Re-ingesting the same file overwrites existing chunks (deterministic IDs)
- [ ] `filterSender` correctly applied in Qdrant filter

---

### Phase 1: Universal Output Schema

Replace `TenderInfoSchema` and `AnswerResponseSchema` in `src/generator/types.ts`.

> **Key insight from TypeScript review:** Split the schema into what Claude actually emits (`LLMResponseSchema`) and the full pipeline result (`QueryResult`). Claude cannot reliably emit `query` or `sourceChunks` — those are injected by the pipeline after parsing.

```typescript
// src/generator/types.ts

// What Claude actually returns — the tool_use input
export const LLMResponseSchema = z.object({
  summary: z.string().max(2000),
  intent: z.enum(['PROJECT_STATE', 'BLOCKERS', 'TIMELINE', 'OWNERSHIP', 'MARKET', 'GENERAL']),
  current_state: z.object({
    phase: z.string().nullable(),
    last_updated: z.string().nullable(),
    key_facts: z.array(z.string()),
  }),
  timeline: z.array(z.object({
    date: z.string(),
    event: z.string().max(500),
    sender: z.string().nullable().optional(),
  })).max(100),
  open_issues: z.array(z.object({
    issue: z.string(),
    raised_by: z.string().nullable(),
    raised_on: z.string().nullable(),
    status: z.enum(['Open', 'Resolved', 'Escalated']),
    is_blocker: z.boolean().optional(),  // merged deal_blockers here
    owner: z.string().nullable().optional(),
  })).max(50),
  ownership: z.array(z.object({
    person: z.string(),
    responsibility: z.string(),
  })).max(30),
  market_context: z.object({
    sourced_from: z.enum(['web_search', 'chat_only']),
    points: z.array(z.string()),
  }),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  confidence_reason: z.string().optional(),  // NEW: CEO needs to know why LOW
  gaps: z.array(z.string().max(500)).max(20),
  low_confidence_claims: z.array(z.string()).max(20),
});

export type LLMResponse = z.infer<typeof LLMResponseSchema>;

// Full query result — assembled by the pipeline, NOT by Claude
export interface QueryResult {
  query: string;
  chatId: string;
  response: LLMResponse;
  sourceChunks: string[];
  retrievedAt: Date;
}

// Backwards-compat alias for routes
export type AnswerResponse = QueryResult;
```

> **No `deal_blockers` as a separate type** — merged into `open_issues` with `is_blocker: true`. Reduces the schema from 13 top-level fields to 10 and eliminates LLM classification ambiguity.
>
> **No `constraints` top-level field** — redirected to `current_state.key_facts`. Eliminated the field where LLM must arbitrarily classify "is this a constraint or a key fact?"
>
> **Added `confidence_reason`** — a CEO seeing "LOW" needs to understand why (insufficient data vs conflicting data vs media omitted).

**Acceptance criteria:**
- [ ] `TenderInfoSchema` and old `AnswerResponseSchema` removed
- [ ] `LLMResponseSchema` and `QueryResult` pass `tsc` with zero type errors
- [ ] `fallbackResponse()` updated to return a valid `QueryResult` shape
- [ ] Zod array `.max()` bounds on all arrays, `.max(2000)` on summary

---

### Phase 2: Per-Chat Entity Config + Generic NER

**2a. Create `src/extractor/entityDiscovery.ts`** — two-phase LLM bootstrapping:

```typescript
// Phase 1: Discovery (haiku, temp 0.2, 20-30 samples)
// Phase 2: Canonicalization (haiku or sonnet, temp 0)

export interface ChatEntityConfig {
  chatId: string;
  domain: string;
  projectNames: string[];     // canonical forms
  companyNames: string[];
  personNames: string[];
  locations: string[];
  topics: string[];
  monetaryUnitLiterals: string[];  // plain strings, NOT regex patterns
  discoveredAt: string;
}

export const ChatEntityConfigSchema = z.object({ /* same shape, Zod-validated */ });
export type ChatEntityConfig = z.infer<typeof ChatEntityConfigSchema>;

export async function discoverEntities(
  chunks: Chunk[],
  chatId: string,
  userProvidedContext?: Partial<ChatEntityConfig>
): Promise<ChatEntityConfig>
```

> **Sampling strategy:** Sample from first, middle, and last thirds of the chat (not just the first N). Stratify by sender to catch speaker-specific jargon. 20–30 chunks at ~500 tokens each.
>
> **Two-phase approach:** Use `claude-haiku` at `temperature: 0.2` for broad discovery (finds edge-case entities). Filter out low-confidence entities from haiku output. Optionally canonicalize with a second cheap call.
>
> **Hallucination guard:** Filter entities where `confidence: "low"` from the haiku response before using them.

**Discovery tool schema (Claude tool_use):**
```typescript
const ENTITY_DISCOVERY_TOOL = {
  name: 'extract_chat_entities',
  description: 'Extract named entities from WhatsApp chat messages',
  input_schema: {
    type: 'object',
    properties: {
      domain: { type: 'string', description: 'one word: construction/software/real_estate/finance/logistics/other' },
      projectNames: { type: 'array', items: { type: 'string' } },
      companyNames: { type: 'array', items: { type: 'string' } },
      personNames: { type: 'array', items: { type: 'string' } },
      locations: { type: 'array', items: { type: 'string' } },
      topics: { type: 'array', items: { type: 'string' }, description: '3-8 recurring themes' },
      monetaryUnitLiterals: { type: 'array', items: { type: 'string' }, description: 'e.g. Cr, USD, €' },
    },
    required: ['domain', 'projectNames', 'companyNames', 'personNames', 'topics'],
  }
};
```

**Persistence:** Store at `data/dictionaries/<chatId>.json` (not `data/configs/` — "dictionaries" better describes domain entity data vs runtime config).

> **Config path in `config.ts`:** `entityDictionaryDir: path.join(config.dataDir, 'dictionaries')` — follows the existing `config.bm25IndexPath` convention. Never hardcode paths in modules.

**In-process cache for query path:**
```typescript
// No per-query file reads — cache with 5-minute TTL
const entityConfigCache = new Map<string, { data: ChatEntityConfig; loadedAt: number }>();
const ENTITY_CACHE_TTL_MS = 5 * 60 * 1000;

export async function getEntityConfig(chatId: string): Promise<ChatEntityConfig | null>
```

**2b. Update `src/extractor/entityExtractor.ts`** — module-level init, not factory:

```typescript
// Follow existing module-level pattern — not a factory
let entityConfig: ChatEntityConfig | null = null;
let PROJECT_PATTERNS: ...[] = [];
let COMPANY_PATTERNS: ...[] = [];

// Called once at ingest/query time for a specific chatId
export function initExtractor(config: ChatEntityConfig): void {
  entityConfig = config;
  PROJECT_PATTERNS = buildPatterns(config.projectNames);
  COMPANY_PATTERNS = buildPatterns(config.companyNames);
}
```

> **Why not a factory:** The existing pattern compiles regex at module load. A factory would recompile per-call. Module-level init called once maintains the pattern. `entityExtractor.ts` and `topicTagger.ts` both have module-level state already.
>
> **ReDoS safety:** All entity names MUST go through existing `escapeRegex()` in `buildPatterns()`. Never construct `RegExp` directly from LLM strings.

**2c. Update `src/extractor/topicTagger.ts`** — accept `topics: string[]` from entity config. Remove hardcoded `TOPIC_KEYWORDS`.

**2d. Delete `src/extractor/dictionaries.ts`**.

**2e. Update ingest API** — accept optional `context` in POST body (merged with auto-discovered).

**Acceptance criteria:**
- [ ] `dictionaries.ts` deleted
- [ ] Entity discovery tested against a real chat sample (both domains: construction + software)
- [ ] `entityExtractor.ts` and `topicTagger.ts` accept injected config
- [ ] `queryParser.ts` year default uses `new Date().getFullYear()`
- [ ] Entity config persisted to `data/dictionaries/<chatId>.json` atomically (`.tmp` → rename)
- [ ] Entity config loaded at query time via in-memory cache (no per-query file read)
- [ ] Discovery fails gracefully — ingest completes with empty config if LLM call fails

---

### Phase 3: Dynamic Prompt Builder + Claude Tool Use

**3a. Replace static `SYSTEM_PROMPT` with a template modifier:**

```typescript
// src/generator/promptBuilder.ts

// Keep the base constant — modified per-chat
export const SYSTEM_PROMPT_BASE = `You are an expert project intelligence analyst...
[STRICT RULES + UNIVERSAL OUTPUT SCHEMA as before]`;

// Template function follows existing buildUserPrompt pattern
export function buildSystemPrompt(
  basePrompt: string,
  entityConfig: ChatEntityConfig,
  chatMetadata: { dateFrom: string; dateTo: string }
): string {
  return basePrompt
    .replace('{DOMAIN}', entityConfig.domain)
    .replace('{PROJECTS}', entityConfig.projectNames.join(', ') || 'auto-detect')
    .replace('{COMPANIES}', entityConfig.companyNames.join(', ') || 'auto-detect')
    .replace('{PEOPLE}', entityConfig.personNames.join(', ') || 'auto-detect')
    .replace('{DATE_RANGE}', `${chatMetadata.dateFrom} to ${chatMetadata.dateTo}`);
}
```

> **Pattern alignment:** `buildSystemPrompt(base, context)` mirrors `buildUserPrompt(query, context)` — both are transformers that take a base + context and produce a string. `queryPipeline.ts` calls `buildSystemPrompt(SYSTEM_PROMPT_BASE, entityConfig, chatMeta)`.

**3b. Replace JSON parsing with Claude tool_use** (`src/generator/claudeClient.ts`):

```typescript
const RESPOND_TOOL: Anthropic.Tool = {
  name: 'respond_to_query',
  description: 'Respond to the business intelligence query with structured analysis',
  input_schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', maxLength: 2000 },
      intent: { type: 'string', enum: ['PROJECT_STATE', 'BLOCKERS', 'TIMELINE', 'OWNERSHIP', 'MARKET', 'GENERAL'] },
      current_state: { /* ... */ },
      timeline: { type: 'array', items: { /* ... */ }, maxItems: 100 },
      open_issues: { type: 'array', items: { /* ... */ }, maxItems: 50 },
      ownership: { type: 'array', items: { /* ... */ }, maxItems: 30 },
      market_context: { /* ... */ },
      confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
      confidence_reason: { type: 'string' },
      gaps: { type: 'array', items: { type: 'string' }, maxItems: 20 },
      low_confidence_claims: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    },
    required: ['summary', 'intent', 'current_state', 'timeline', 'open_issues',
               'market_context', 'confidence', 'gaps', 'low_confidence_claims'],
  },
};

// Force Claude to always call the tool — eliminates "Claude decides to explain instead of responding"
const response = await anthropic.messages.create({
  model: config.claudeModel,
  max_tokens: config.claudeMaxTokens,
  temperature: 0,
  system: systemPrompt,
  tools: [RESPOND_TOOL],
  tool_choice: { type: 'tool', name: 'respond_to_query' },  // forced
  messages: [{ role: 'user', content: userPrompt }],
});

const toolUse = response.content.find(b => b.type === 'tool_use');
const result = LLMResponseSchema.safeParse(toolUse?.input);
```

> **Why tool_use over JSON parsing:** Claude is RLHF-trained to fill tool parameters correctly. `tool_choice: forced` guarantees a tool call even when Claude has low confidence and "wants to explain". The explanation still appears — inside the `summary` field.

**3c. Parameterize `contextAssembler.ts` domain glossary:**

```typescript
// Accept optional domain glossary instead of hardcoded BOP terms
export function assembleContext(
  chunks: RetrievedChunk[],
  glossary?: string
): string
```

**Acceptance criteria:**
- [ ] `SYSTEM_PROMPT` constant replaced with `SYSTEM_PROMPT_BASE` + `buildSystemPrompt()`
- [ ] `generateAnswer` uses tool_use with `tool_choice: forced`
- [ ] All malformed-JSON error paths removed (tool_use eliminates them)
- [ ] Domain glossary parameterized in `contextAssembler.ts`

---

### Phase 4: Topic Thread Segmentation

**4a. Update `src/chunker/types.ts`** — add `topicThread` and `chunkLevel`:

```typescript
export interface ChunkMetadata {
  // ... existing fields ...
  topicThread: string | null;   // dominant entity name (project or company)
  chunkLevel: 0 | 1;           // 0 = raw message chunk, 1 = digest summary
  parentChunkId: string | null; // for digest chunks: points to the source raw chunks' first ID
}
```

**4b. Create `src/chunker/topicThreadAssigner.ts`**:

Topic detection algorithm (entity-density + time-gap, no ML deps):

```typescript
/**
 * Two-pass algorithm:
 * 1. Score each chunk by entity density (how many known entities per message)
 * 2. A topic boundary is detected when:
 *    - Jaccard similarity between consecutive chunk entity sets drops < 0.2, OR
 *    - Time gap between chunks exceeds 60 minutes (already handled by time-window chunker)
 *    - A sentinel phrase appears ("regarding [PROJECT]", "@all", "new topic")
 *
 * Cosine similarity between consecutive chunk embeddings can also be used
 * post-embedding (threshold 0.65) — free since embeddings are already computed.
 */
export function assignTopicThreads(chunks: Chunk[], config: ChatEntityConfig): Chunk[]
```

> **`topicThread` is a string, not array.** Dominant entity wins (first projectName, fallback to first companyName, fallback to null). If a chunk mentions multiple projects, the first one mentioned wins. This keeps Qdrant filter as `MatchValue` (single value), not `MatchAny`.

**4c. Add Qdrant indexes** (`src/indexer/schema.ts`):
```typescript
topicThread: 'topicThread',  // keyword index
chunkLevel: 'chunkLevel',    // integer index
```

**4d. Update `hybridRetriever.ts`** — add `topicThread` filter:
- `chunkLevel: 0` filter by default (raw chunks only, unless query intent is PROJECT_STATE)
- `topicThread` filter when a specific project/company is detected in the query

**Acceptance criteria:**
- [ ] `topicThread` stored in Qdrant with keyword index
- [ ] Queries mentioning a specific project return only that thread's chunks
- [ ] Chunks with no entity have `topicThread: null` and still retrievable by semantic search
- [ ] `chunkLevel` filter correctly excludes digest chunks from detail queries

---

### Phase 5: Conditional Web Search Enrichment (Pre-Generation)

> **Architecture change from original plan:** Web search runs BEFORE the Claude call for MARKET intent, not after. This means the summary accurately reflects both chat and web context in one LLM call, avoiding a second "summary refresh" call.

**5a. Create `src/generator/webSearchEnricher.ts`**:

```typescript
const MARKET_KEYWORDS = /\b(market|competitor|industry|trend|price|news|current|latest|outlook|forecast)\b/i;

export function shouldEnrichWithWebSearch(query: string): boolean {
  return MARKET_KEYWORDS.test(query);
}

export async function composeWebSearchQueries(
  query: string,
  entityConfig: ChatEntityConfig
): Promise<string[]> {
  // Small LLM call to compose 1-3 targeted queries
  // Enforce: only canonical entity names from entityConfig may appear in queries
  // Never use raw LLM output strings in search queries (security)
}

export async function fetchWebContext(
  searchQueries: string[],
  timeoutMs = 3000
): Promise<WebSearchResult[]> {
  // Promise.allSettled (parallel, not sequential) + timeout per query
  const capped = searchQueries.slice(0, 3);
  const results = await Promise.allSettled(
    capped.map(q => Promise.race([runWebSearch(q), sleep(timeoutMs).then(() => null)])
  );
  // Filter settled rejections and timeouts
}
```

**5b. Update `src/pipeline/queryPipeline.ts`** — web search PRE-generation:

```typescript
// If MARKET intent detected from query keywords → fetch web context first
const webContext = shouldEnrichWithWebSearch(queryText) && config.enableWebSearch
  ? await fetchWebContext(await composeWebSearchQueries(queryText, entityConfig))
  : [];

// Inject web context into user prompt before the Claude call
const userPrompt = buildUserPrompt(queryText, assembledContext, webContext);
```

**5c. Update `src/generator/promptBuilder.ts`** — `buildUserPrompt` accepts optional `webContext`:

```typescript
export function buildUserPrompt(
  query: string,
  assembledContext: string,
  webContext?: WebSearchResult[]
): string {
  const webSection = webContext?.length
    ? `\nWEB CONTEXT (current market information):\n${webContext.map(r => r.snippets.join('\n')).join('\n---\n')}`
    : '';
  return `QUESTION: ${query}\n\nCHAT EXCERPTS:\n${assembledContext}${webSection}\n\nAnswer based on the above.`;
}
```

**Acceptance criteria:**
- [ ] Market queries trigger web search BEFORE Claude call
- [ ] Non-market queries do NOT trigger web search
- [ ] Summary reflects both chat and web context (not just chat)
- [ ] Web search fails gracefully (3s timeout, `chat_only` if no results)
- [ ] Max 3 web searches per query
- [ ] Only canonical entity names from `entityConfig` used in search query composition

---

### Phase 6: Digest Chunks (Opt-In, ENABLE_DIGEST_CHUNKS=false)

> **Opt-in because:** Phase 4 (topic threads) already improves retrieval. Digest chunks add LLM cost at ingest. Evaluate after Phase 4 before enabling.

**Key architectural improvements over original plan:**

**Per-day batching** (not per day×topic — eliminates N+1 LLM calls):
```typescript
// Instead of: for each day, for each topic → 1 LLM call (150 calls for 30 days × 5 topics)
// Do: for each day → 1 LLM call with all topics as structured array output
// Result: 30 calls instead of 150 for the same coverage

// Digest prompt output:
// { date, digests: [{ topic: string, summary: string, keyFacts: string[] }] }
```

**`digestSourceHash` for incremental re-ingest:**
```typescript
// Hash of sorted sourceChunkIds — if unchanged, skip LLM call
const digestHash = createHash('md5').update([...sourceChunkIds].sort().join(',')).digest('hex');
// If existing Qdrant digest point has same hash → skip generation
```

**Deterministic digest point IDs:**
```typescript
// UUID v5 from date string — re-ingest of same day overwrites same point
const digestChunkId = uuidV5(`digest-${chatId}-${YYYY-MM-DD}`, NAMESPACE_UUID);
```

**Cleanup on forceReindex:** `DELETE by chatId` removes ALL point types (raw + digest). Re-ingest generates fresh digests. Never leave orphaned digest chunks.

**Acceptance criteria (only if ENABLE_DIGEST_CHUNKS=true):**
- [ ] Per-day batching confirmed (1 LLM call per day, not per topic)
- [ ] Digest chunks have `chunkLevel: 1` in payload
- [ ] `digestSourceHash` prevents duplicate LLM calls on unchanged data
- [ ] `forceReindex` deletes both raw and digest chunks
- [ ] Digest chunks visible in high-level state queries (manually verified)

---

## System-Wide Impact

### Interaction Graph
- `ingestPipeline.ts` now calls `discoverEntities()` (1 LLM call), `assignTopicThreads()`, optional `generateDigestChunks()` (O(days) batched LLM calls)
- `queryPipeline.ts` reads entity config cache (~1ms), optionally calls `composeWebSearchQueries()` + `fetchWebContext()` PRE-generation
- `buildBM25IndexForChat()` called at ingest completion; LRU cache means subsequent queries for same chatId are instant
- Tool_use in `claudeClient.ts` replaces JSON parsing; `tool_choice: forced` guarantees structured output

### Error & Failure Propagation
- If `discoverEntities()` fails at ingest: fall back to empty config. Ingest must still complete.
- If entity config missing at query time: fall back to empty config. Query must still run.
- If web search fails (timeout or API error): `market_context.sourced_from = 'chat_only'`, add entry to `gaps[]`
- If `topicThread` filter returns 0 results: retry with unfiltered search (log filter-miss rate)
- If BM25 cache miss during query: trigger rebuild (mutex prevents duplicate rebuilds); serve result after rebuild

### State Lifecycle Risks
- **Qdrant schema evolution:** new fields (`chatId`, `topicThread`, `chunkLevel`) have null values on existing points. Deploy `setPayload` backfill script BEFORE deploying any query-time filter on new fields.
- **chatId backfill for existing points:** `chatId = sha256(payload.sourceFile)` — computable from existing payload, no file re-read needed.
- **Atomic entity config write:** write to `data/dictionaries/<chatId>.json.tmp`, then rename.
- **Startup orphan detection:** for each config file, verify at least one Qdrant point exists for that chatId. Log orphans; do not auto-repair.

### API Surface Parity
- `POST /ingest` gains: optional `context`, returns `{ jobId, chatId }` instead of `IngestResult`
- `POST /query` gains: required `chatId` (optional for single-chat use), response shape changes to `QueryResult`
- New: `GET /ingest/:jobId`, `GET /chats`
- Breaking: `AnswerResponse.tenders[]` removed — new `response.open_issues[]` and `response.current_state`

---

## Acceptance Criteria

### Functional
- [ ] Ingest any WhatsApp `.txt` export regardless of domain (tested: construction + software)
- [ ] Auto-discover entities from any chat without manual config
- [ ] CEO queries answered correctly: project state, blockers, timeline, ownership, market
- [ ] `intent` field correctly classified in >90% of test queries
- [ ] Topic thread filtering reduces irrelevant chunks in top-15 by >30% (vs unfiltered)
- [ ] Web search triggered pre-generation for market queries; not triggered for factual queries
- [ ] Two chats ingested; queries with `chatId` return only that chat's data

### Non-Functional
- [ ] Ingest latency ≤ 20s for 1,000-message chat (entity discovery + chunking)
- [ ] Query latency ≤ 3s (no web search); ≤ 10s (with web search, 3 parallel searches)
- [ ] BM25 cache warm for active chatIds; cold-start rebuild < 2s per chatId
- [x] `tsc` zero errors on full project
- [x] No API keys in any log output

### Quality Gates
- [ ] Existing 5 ground truth queries updated to match new `QueryResult` schema
- [ ] New ground truth queries: project state, blockers, ownership, market (1 each)
- [x] Security: `claudeClient.ts:19` removed; rate limiting added; error messages sanitized

---

## Security Fixes (Immediate)

These must be addressed before or during Stage 2, not after:

| Priority | Fix | File |
|---|---|---|
| CRITICAL | Remove `console.log(...config)` — leaks API keys on every query | `src/generator/claudeClient.ts:19` |
| HIGH | Add `express-rate-limit`: 20 req/min on `/query`, 5 req/min on `/ingest` | `src/index.ts` |
| HIGH | Lock down `cors()` to specific origin (not wildcard) | `src/index.ts` |
| HIGH | Replace `err.message` in 500 responses with generic message + server-side log | `src/routes/ingest.ts:50`, `src/routes/query.ts:42` |
| HIGH | Lower JSON body limit to `16kb` on query route | `src/index.ts` |
| MEDIUM | Sanitize `multer` `originalname`: `path.basename()` + strip non-safe chars | `src/routes/ingest.ts:20` |
| MEDIUM | Add Zod `.max()` bounds to all arrays and key strings in response schema | `src/generator/types.ts` |
| LOW | Fix `optionalEnvInt` to guard against `NaN` from invalid env values | `src/config.ts` |

---

## Dependencies & Risks

| Risk | Mitigation |
|---|---|
| Entity discovery LLM call fails | Fall back to empty config; ingest still completes |
| Auto-discovered entities miss key names (sampling bias) | User-provided context overrides; sample first/middle/last thirds |
| Qdrant schema change breaks existing queries | Backfill `chatId`/`topicThread`/`chunkLevel` on existing points before deploying filters |
| BM25 memory pressure (100 chatIds) | LRU at 25 slots (~150 MB); cold chatIds rebuild on demand |
| Web search API unavailable | `ENABLE_WEB_SEARCH=false` by default; graceful `chat_only` fallback |
| `topicThread` filter too narrow | Retry with unfiltered search on 0 results; log filter-miss rate |
| chatId collision via same filename | Document: same filename = same chatId (intentional upsert behavior); add `forceNewChatId` option if needed |
| Tool_use schema drift | `LLMResponseSchema.safeParse(toolUse.input)` validates at runtime; Zod catches drift |

## Deferred (Known Gaps, Out of Scope)

- **Cross-chat querying** ("blockers across all my projects") — needs query router + result aggregation
- **Relative date expressions** ("last week", "past 3 days") — chrono-node or similar NLP date parser
- **Conversation reply threading** — WhatsApp reply context stripped by parser
- **HyDE (Hypothetical Document Embeddings)** — embed hypothetical answer for better recall; add after baseline is stable
- **Batch query endpoint** (`POST /query/batch`) — useful for morning briefing; Stage 3 when UI exists
- **Webhook/callback for ingest completion** — useful for autonomous CEO agent; Stage 4
- **Proactive alerts / push notifications** — Stage 4 concern

---

## Files to Change

| File | Change |
|---|---|
| `src/generator/types.ts` | Replace tender schema with `LLMResponseSchema` + `QueryResult` interface |
| `src/generator/promptBuilder.ts` | Add `buildSystemPrompt(base, config, meta)`, update `buildUserPrompt` for web context |
| `src/generator/claudeClient.ts` | Use tool_use (`tool_choice: forced`); fix API key leak line 19; use `LLMResponseSchema.safeParse` |
| `src/extractor/entityExtractor.ts` | Add `initExtractor(config)` module-level init; remove `dictionaries` import |
| `src/extractor/topicTagger.ts` | Accept `topics[]` from config; remove hardcoded TOPIC_KEYWORDS; remove dead `extractBidResults` |
| `src/extractor/dictionaries.ts` | **Delete** |
| `src/chunker/types.ts` | Add `topicThread: string \| null`, `chunkLevel: 0 \| 1`, `parentChunkId: string \| null` |
| `src/chunker/timeWindowChunker.ts` | Replace `uuidv4()` with `deterministicChunkId()` |
| `src/indexer/schema.ts` | Add `chatId`, `topicThread`, `chunkLevel` to `PAYLOAD_FIELDS` with indexes |
| `src/indexer/qdrantClient.ts` | Include `chatId` in every upserted point; `scrollAllForChat(chatId)` with field selection |
| `src/retriever/queryParser.ts` | Replace hardcoded year with `new Date().getFullYear()` |
| `src/retriever/hybridRetriever.ts` | Mandatory `chatId` filter; `topicThread` + `chunkLevel` filters; wire `filterSender`; remove dead `normalize`; fix `Math.min/max` spread |
| `src/retriever/bm25Index.ts` | `BM25IndexManager` with LRU cache (lru-cache); `buildBM25IndexForChat`; rebuild mutex; remove dead `loadIndexState` branch |
| `src/generator/contextAssembler.ts` | Parameterize `DOMAIN_GLOSSARY`; remove hardcoded BOP terms |
| `src/pipeline/ingestPipeline.ts` | Add entity discovery, topic threading, optional digest steps; async-ready with `onProgress` callback |
| `src/pipeline/queryPipeline.ts` | Accept `chatId`; load entity config (cached); pre-generation web search; tool_use response handling |
| `src/routes/ingest.ts` | Accept optional `context`; return `{ jobId, chatId }` immediately; `setImmediate` for async |
| `src/routes/query.ts` | Accept `chatId`; return `QueryResult` |
| `src/config.ts` | Add `ENABLE_WEB_SEARCH`, `ENABLE_DIGEST_CHUNKS`, `entityDictionaryDir`, `discoveryModel` |
| `src/index.ts` | Add rate limiting; lock CORS; call `warmBM25Cache()` at startup |

## New Files

| File | Purpose |
|---|---|
| `src/extractor/entityDiscovery.ts` | Two-phase LLM entity bootstrapping + config persistence + cache |
| `src/chunker/topicThreadAssigner.ts` | Assign `topicThread` via entity-density + Jaccard similarity |
| `src/chunker/digestChunkGenerator.ts` | Per-day batched digest chunks (opt-in, `ENABLE_DIGEST_CHUNKS`) |
| `src/generator/webSearchEnricher.ts` | Pre-generation web search; entity-safe query composition |
| `src/pipeline/types.ts` | `IngestJob`, `IngestPhase`, `IngestStatus` types |
| `src/routes/chats.ts` | `GET /chats` — list ingested chats from Qdrant facet |
| `src/routes/ingestStatus.ts` | `GET /ingest/:jobId` — async ingest progress |
| `scripts/backfill-chatId.ts` | One-time migration: set `chatId` on existing Qdrant points from `sourceFile` payload |

---

## Success Metrics

1. Any WhatsApp `.txt` export can be ingested and queried without manual config
2. CEO queries about non-tender projects (software, real estate, logistics) return accurate answers
3. `intent` classification verified on 10+ diverse query types across 2+ domains
4. Two chats ingested: queries with `chatId=A` never return results from `chatId=B`
5. No API keys appear in server logs under any query load

---

## Sources & References

### Origin
- **Brainstorm document:** [docs/brainstorms/2026-03-15-universal-project-intelligence-brainstorm.md](../brainstorms/2026-03-15-universal-project-intelligence-brainstorm.md)
  - Key decisions: fully generic domain, auto-discovered + user-provided entity config, intent-aware universal schema, topic segmentation chunking, pre-generation web search

### Research Insights
- Multi-tenancy: Qdrant official "Multiple Partitions" guide — single collection + keyword index + mandatory chatId filter
- Tool use: Anthropic tool use docs — `tool_choice: forced` for reliable JSON
- Hierarchical RAG: RAPTOR paper (Sarthi et al. 2024, arxiv 2401.18059); HyDE (Gao et al. 2022)
- BM25 isolation: LRU eviction pattern; `lru-cache` npm package

### Internal References
- Ingest orchestrator: `src/pipeline/ingestPipeline.ts:24`
- Query orchestrator: `src/pipeline/queryPipeline.ts:21`
- Claude API call: `src/generator/claudeClient.ts:22`
- Current Zod schemas: `src/generator/types.ts:1`
- Entity extractor: `src/extractor/entityExtractor.ts:39`
- Qdrant payload fields: `src/indexer/schema.ts:16`
- **API key leak (fix immediately):** `src/generator/claudeClient.ts:19`
- **Random chunk IDs (fix immediately):** `src/chunker/timeWindowChunker.ts:97`
- **Dead BM25 code:** `src/retriever/bm25Index.ts` loadIndexState branch
- **Dead normalize function:** `src/retriever/hybridRetriever.ts:53-64`
