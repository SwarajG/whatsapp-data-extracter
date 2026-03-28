---
title: "Qdrant upsert fails with lone surrogate in hex escape"
category: runtime-errors
date: 2026-03-16
tags: [qdrant, json, utf16, surrogate, whatsapp, encoding]
module: indexer
symptom: "ApiError: Bad Request — Format error in JSON body: lone leading surrogate in hex escape"
root_cause: "WhatsApp chat exports contain broken UTF-16 surrogate characters (from emoji) that are invalid in JSON"
---

## Problem

When upserting chunks to Qdrant after parsing a WhatsApp ZIP export with media files, the upsert fails at ~80% progress:

```
ApiError: Bad Request
url: http://localhost:6333/collections/whatsapp_chunks/points?wait=true
data: {
  status: {
    error: 'Format error in JSON body: lone leading surrogate in hex escape at line 1 column 927909'
  }
}
```

## Root Cause

WhatsApp chat exports contain emoji and special characters that include lone UTF-16 surrogates (e.g., `\uD83D` without a matching `\uDC00-\uDFFF` low surrogate). These are invalid in JSON per RFC 8259. Node.js strings can hold them, but when `JSON.stringify()` serializes them for the Qdrant HTTP API, the server rejects the malformed JSON.

## Solution

Add a `sanitizeString` helper in `src/indexer/qdrantClient.ts` that replaces lone surrogates with the Unicode replacement character (`\uFFFD`):

```typescript
function sanitizeString(s: string): string {
  return s.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD'
  );
}
```

Apply it to all text fields before upsert:

```typescript
payload: {
  text: sanitizeString(chunk.text),
  messages: chunk.messages.map((m) => ({
    sender: sanitizeString(m.sender),
    content: sanitizeString(m.content),
    // ... other fields
  })),
}
```

## Prevention

- Always sanitize user-generated text content before sending to any JSON-based API (Qdrant, Elasticsearch, etc.)
- WhatsApp exports are particularly prone to encoding issues due to emoji-heavy content across multiple platforms (iOS, Android)
