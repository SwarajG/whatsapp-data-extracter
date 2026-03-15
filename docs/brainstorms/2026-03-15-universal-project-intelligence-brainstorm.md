# Brainstorm: Universal Project Intelligence Assistant

**Date:** 2026-03-15
**Status:** Draft
**Topic:** Transform the WhatsApp Chat RAG from a KCPL-specific tender tracker into a universal project intelligence assistant for CEO/executive use.

---

## What We're Building

A domain-agnostic chat intelligence layer that any CEO or executive can use to query any WhatsApp group chat and get a structured, confident answer about a project's current state — covering timelines, open issues, deal blockers, constraints, key decisions, and market context.

**Primary persona:** CEO / upper management who receives a WhatsApp group as a project communication channel and wants to ask natural-language questions like:
- "What's the current status of Project Alpha?"
- "What are the blockers stopping us from closing this deal?"
- "Who is responsible for the delayed deliverables?"
- "What's the market sentiment around this technology right now?"

**Not building:** A general-purpose chatbot. The focus is always extracting grounded facts from the chat, enriched with web context where helpful.

---

## Why This Approach

The current system is structurally sound — the pipeline (parse → chunk → embed → index → query → generate) is well-abstracted. The domain coupling is concentrated in just 3–4 files. The redesign avoids rewriting what works and instead:

1. **Generalizes the extraction layer** — replace KCPL-specific dictionaries with auto-discovered + user-provided entity configs
2. **Replaces the rigid tender schema** with an intent-aware, universal project state card
3. **Adds auto-triggered web search** for market/external context
4. **Adds topic segmentation** on top of time-window chunking for better retrieval precision

---

## Key Decisions

### 1. Output Schema — Intent-Aware Project State Card

Replace `TenderInfoSchema` with a universal schema that has a fixed core + flexible sections. The LLM always returns the core; it populates additional sections only when relevant to the query intent.

```json
{
  "summary": "2-4 sentence executive answer",
  "intent": "PROJECT_STATE | BLOCKERS | TIMELINE | OWNERSHIP | MARKET | GENERAL",
  "current_state": {
    "phase": "e.g. Negotiation / Development / Deployment",
    "last_updated": "YYYY-MM-DD",
    "key_facts": ["fact 1 (per Person on Date)", "fact 2"]
  },
  "timeline": [
    { "date": "YYYY-MM-DD", "event": "...", "sender": "..." }
  ],
  "open_issues": [
    { "issue": "...", "raised_by": "...", "raised_on": "YYYY-MM-DD", "status": "Open|Resolved|Escalated" }
  ],
  "deal_blockers": [
    { "blocker": "...", "owner": "...", "since": "YYYY-MM-DD" }
  ],
  "constraints": ["..."],
  "ownership": [
    { "person": "...", "responsibility": "..." }
  ],
  "market_context": {
    "sourced_from": "web_search | chat_only",
    "points": ["..."]
  },
  "confidence": "HIGH | MEDIUM | LOW",
  "gaps": ["missing info due to <Media omitted> or deleted messages"],
  "low_confidence_claims": ["..."]
}
```

**Intent-driven emphasis:** The system prompt instructs the LLM to lead with the section most relevant to the detected intent. For a blocker query, `deal_blockers` comes first and is populated exhaustively. For a timeline query, `timeline` is rich and others are sparse.

---

### 2. Entity Discovery — Hybrid Auto + User-Provided

**At ingest time (auto-discovery):**
- Sample 20–30 chunks spread across the full chat (first, middle, last thirds)
- Run a cheap LLM call: "Extract all project names, company names, people names, locations, and key topics from this chat sample. Return as JSON."
- Persist the discovered entity config as a per-chat metadata file (e.g., `data/configs/<chatId>.json`)
- Use this config to seed NER tagging during full ingest

**At upload time (user-provided context, optional):**
- Accept an optional `context` object in the ingest API request:
  ```json
  { "projectName": "...", "domain": "...", "keyCompanies": [...], "keyPeople": [...] }
  ```
- Merge with auto-discovered entities; user-provided takes precedence on conflicts

**Result:** Per-chat entity dictionaries replace the hardcoded `dictionaries.ts`. The global dict file is removed entirely.

---

### 3. Web Search — Auto-Triggered

**Trigger condition:** After retrieval + generation, a post-processing step checks:
- Does the query contain market/competitive/external keywords? (e.g., "market", "competitors", "industry", "trend", "price", "news")
- Did the LLM set `intent = "MARKET"` or include a `market_context` with `"sourced_from": "web_search"`?

If triggered:
1. Extract key entities from the query + the generated answer (project names, company names, technology keywords)
2. Use a small LLM call to compose 1–3 targeted web search queries from those entities
3. Fetch top results, extract relevant paragraphs
4. Append to `market_context.points` with `sourced_from: "web_search"`

**Tools:** Use an MCP web search tool (already available in this environment) or Tavily API as a fallback. Keep it to 2–3 searches max per query to control latency.

---

### 4. Chunking — Time-Window + Topic Segmentation

**Keep the current 2-hour time-window chunker** (it works well). Add a post-chunking topic segmentation pass:

1. After time-window chunking, run entity tagging on each chunk
2. Group consecutive chunks that share the same dominant project/topic entity into **topic threads**
3. Store `topicThread` as a new payload field in Qdrant alongside the chunk
4. At query time, filter by `topicThread` if a specific project is detected in the query

**Effect:** A CEO asking "what's happening with Project Alpha?" gets chunks from the Project Alpha thread only, not unrelated conversations from the same time window.

**Additional improvement — rolling summary chunks:**
- During ingest, generate a lightweight daily/weekly "digest" chunk: "Summary of [date range] conversation about [topic]"
- Index these digest chunks alongside raw chunks
- High-level state queries retrieve digest chunks first; detail queries retrieve raw chunks

---

### 5. Prompt Architecture — Universal + Domain-Agnostic

Replace the hardcoded `SYSTEM_PROMPT` with a template that:
1. Accepts the per-chat entity config (discovered project names, key people, domain)
2. Does not mention KCPL, tenders, or any specific company
3. Instructs the LLM on the universal output schema
4. Guides intent detection (the LLM classifies its own answer intent)

```
You are an expert project intelligence analyst.
You analyze WhatsApp group chat exports to help executives understand project status.

The chat is from the domain: {domain}
Key projects discussed: {projectNames}
Key organizations: {companyNames}
Key people: {personNames}

[STRICT RULES + UNIVERSAL OUTPUT SCHEMA]
```

---

## Proposed Architecture Changes

```
Ingest Pipeline (new):
  parse → timeWindowChunk → [NEW] autoDiscoverEntities → tagEntities → createTopicThreads
       → [NEW] generateDigestChunks → embed → indexToQdrant

Query Pipeline (new):
  parseQuery → hybridSearch (with topicThread filter) → assembleContext
       → buildDynamicPrompt → generateAnswer (Claude, self-classifies intent)
       → [NEW] conditionalWebSearch → mergeMarketContext → returnResponse
```

> **Note on intent detection:** No separate intent detection step is needed. The `intent` field in the output schema causes Claude to self-classify during generation at zero extra cost. The web search enricher reads this field to decide whether to trigger.

---

## Constraints & Cost Notes

- Auto-discovery LLM call at ingest: ~1 API call per chat upload (cheap model, 20–30 chunks sampled). Acceptable cost at this scale.
- Web search enrichment: capped at 2–3 searches per query to bound latency.
- Digest chunk generation: 1 LLM call per day/week of chat data during ingest. Cost scales with chat size — acceptable for executive-use cadence (not high-frequency ingestion).

---

## What We're NOT Building (YAGNI)

- Multi-tenancy / auth (Stage 4 per existing roadmap)
- Real-time streaming chat analysis
- A UI (Stage 3 per existing roadmap)
- Fine-tuning or custom ML models
- Support for non-WhatsApp chat formats (keep scope to .txt exports for now)
