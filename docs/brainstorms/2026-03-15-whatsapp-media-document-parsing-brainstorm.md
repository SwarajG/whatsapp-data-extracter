---
title: WhatsApp Media & Document Parsing
topic: media-document-parsing
date: 2026-03-15
status: complete
---

# WhatsApp Media & Document Parsing

## What We're Building

Extend the WhatsApp Chat RAG pipeline to extract and index content from media files shared within WhatsApp group chats — PDFs, Word documents, Excel/Sheets, and images. When users export a WhatsApp chat "with media included," the export folder contains both the `.txt` chat file and all shared media files. Currently, these media references appear as `<Media omitted>` in the chat and are never extracted. After this feature, the RAG system will parse those documents and images, link the extracted content back to the chat message where they were shared, and include that content in retrieval and answer generation.

**Goal:** Achieve clear, complete answers that draw on the full group conversation — text messages, shared documents, spreadsheets, and images alike. The LLM should be able to distinguish between what someone *said* in chat versus what was in a *shared document*, and cite both precisely.

## Why This Approach

### Approach chosen: Pre-parse + inject with splitting for large documents

Extract text from each media file, then replace the `<Media omitted>` placeholder in the parsed chat with the extracted content. For large documents (>1000 words), split into sub-chunks linked to the parent message. This feeds naturally into the existing chunker/embedder/indexer pipeline with minimal changes.

**Why not a parallel document pipeline?** More complex retrieval logic with two chunk types, and for a POC the simpler injection approach gives us 90% of the value. Can evolve to parallel pipeline later if needed.

**Why not LLM-summarize only?** Loses document detail — can't answer specific questions about exact numbers, contract clauses, cell values in spreadsheets. We need full text extraction.

## Key Decisions

### 1. Upload format: ZIP file

Users zip the entire WhatsApp export folder (`.txt` + media files) and upload a single `.zip`. Simplest UX, works cross-platform.

**ZIP security constraints:**
- Validate all extracted paths — reject any containing `..` or absolute paths (path traversal guard)
- Cap total unzipped size at 500 MB (configurable via `MAX_UNZIP_SIZE_MB`)
- Extract to a sandboxed temp directory, clean up after ingest completes or fails
- Reject nested ZIPs

### 2. Media-to-message linking

Match each media file to the `<Media omitted>` chat message where it was shared. WhatsApp filename conventions vary by platform:
- **Android:** `IMG-20250418-WA0023.jpg`, `DOC-20250418-WA0001.pdf`
- **iOS:** `00000023-PHOTO-2025-04-18-10-23-45.jpg`
- **Some exports** include the filename inline: `Swapnil: BOQ_Nabinagar.pdf (file attached)`

**Matching strategy (ordered):**
1. Check if the `.txt` references the filename directly in a message
2. Parse the timestamp from the filename (both Android and iOS patterns) and match to the nearest `<Media omitted>` message within a 60-second window
3. Fall back to file modification time proximity
4. If no match found, create an "unlinked document" chunk at the end of the timeline with a note that the source message couldn't be determined

**Skip these file types:** `.vcf` (vCards), `.opus`/`.mp3`/`.ogg` (audio — out of scope), `.mp4`/`.3gp` (video), `.nomedia`, group icons/profile photos (typically small <10KB images in a `.Shared` subfolder).

### 3. Image parsing: OCR + Vision fallback

Try OCR (Tesseract) first. If no meaningful text is extracted (< 20 characters), fall back to Claude Vision API for a rich description.

**Image edge cases:**
- **Stickers/GIFs/emojis** (< 50 KB): Skip entirely — no useful content. Filter by file size threshold.
- **Screenshots of text** (emails, websites, documents): Primary OCR use case — Tesseract handles these well.
- **Photos of physical documents** (handwritten notes, whiteboard photos): OCR may struggle — Vision fallback gives good results here.
- **WhatsApp compression:** WhatsApp compresses images significantly. OCR still works on compressed JPEGs but quality degrades. Store a `confidence` metric from Tesseract and prefer Vision for low-confidence OCR results.
- **Very large images (>5 MB):** Resize to max 2048px before OCR/Vision to control memory and API costs.

### 4. Large document splitting

Documents over ~1000 words get split into sub-chunks, each linked back to the parent chat message via `parentMessageId`. Sub-chunks carry the same timestamp and sender as the original message.

**Splitting strategy:**
- For PDFs: split by page boundaries (natural breaks), then merge small pages
- For Word docs: split by heading boundaries (H1/H2), fall back to paragraph boundaries
- For Excel: split by sheet (each sheet becomes one chunk)
- Each sub-chunk is prefixed with position context: `[Page 3 of 12]` or `[Sheet: BOQ Summary]`

### 5. Text representation for best RAG results

**This is the most critical decision for answer quality.** How extracted document content is represented as text determines how well the LLM can reason over it.

**Structured text format per document type:**

- **PDF/Word text content:** Preserve paragraph structure. Prefix with `📄 [Document: filename.pdf, Page N] ` so the LLM can cite the source.

- **Tables (PDF/Word/Excel):** Represent as **markdown tables**, not flat text. LLMs reason far better over markdown table structure:
  ```
  📊 [Spreadsheet: BOQ_Nabinagar.xlsx, Sheet: Summary]
  | Item | Description | Qty | Unit | Rate | Amount |
  |------|------------|-----|------|------|--------|
  | 1.1  | Clarifier 300 m³/h | 2 | Nos | 45,00,000 | 90,00,000 |
  ```
  For large tables (>50 rows), chunk into groups of 25 rows, each retaining the header row.

- **Images (OCR result):** Prefix with `🖼️ [Image: IMG-20250418-WA0023.jpg, OCR] ` for OCR text, or `🖼️ [Image: ..., Vision description] ` for Vision-generated descriptions.

- **Images (Vision result):** Use a structured prompt to Claude Vision: *"Describe what this image shows in the context of a business/project group chat. Extract any text, numbers, names, dates, or data visible. If it's a screenshot, transcribe the visible content."*

### 6. Excel/spreadsheet handling (critical for business data)

Construction bid documents, BOQs, qualification criteria, and financial data are frequently shared as Excel files. These contain the most actionable data.

- Extract **all sheets**, not just the first — each sheet becomes a separate chunk
- Preserve **header rows** — detect first non-empty row as header, repeat it in each table chunk
- Handle **merged cells** — unmerge and fill down/right
- Convert **number formats** — preserve the numeric precision, include currency symbols if present
- **Empty rows/columns:** Strip trailing empties but preserve intentional gaps (detect by checking if >3 consecutive empties)
- Sheet names become chunk metadata: `extractedFrom: "BOQ_Nabinagar.xlsx#Summary"`

### 7. Parsing libraries (POC)

- **PDF** — `pdf-parse` (simple, fast, good for text-based PDFs). For table extraction from PDFs, consider `pdf-table-extractor` as a complement.
- **Word (.docx)** — `mammoth` (extracts text + basic structure). Note: does NOT handle `.doc` (legacy format). If `.doc` files are encountered, log a warning and skip.
- **Excel (.xlsx/.xls)** — `exceljs` (reads .xlsx with good sheet/cell support). For `.xls` (legacy), `exceljs` has limited support — use `xlsx` package as fallback.
- **Images (.jpg, .png, .webp)** — `tesseract.js` for OCR, Claude Vision API as fallback
- **ZIP extraction** — `adm-zip` (synchronous, simple API, good for POC)

### 8. New ingest phase

`MEDIA_EXTRACTION` phase added to the ingest pipeline between `PARSING` and `CHUNKING`. Progress callback updated.

**Extraction should be parallelized** — process up to 5 files concurrently (`Promise.allSettled` with concurrency limiter). Tesseract.js is slow (~2-5s per image); with 50+ images in a chat export, sequential processing would take minutes.

**Error tolerance:** If a single file fails to parse (corrupted PDF, password-protected file), log the error and continue with remaining files. The `<Media omitted>` placeholder stays for that message. Don't fail the entire ingest.

### 9. Chunk metadata extension

Add to `ChunkMetadata`:
- `sourceType: 'chat' | 'document' | 'image'` — what kind of content this chunk contains
- `extractedFrom: string | null` — original media filename (e.g., `BOQ_Nabinagar.xlsx#Summary`)
- `extractionConfidence: number | null` — 0-1 score from OCR confidence or parse success

### 10. Prompt engineering for mixed content

The system prompt (`promptBuilder.ts`) must be updated to tell the LLM:
- Chunks may contain extracted document content (prefixed with 📄/📊/🖼️)
- Distinguish between what someone *said in chat* vs what was *in a shared document*
- When citing, reference both: *"Per the BOQ shared by Swapnil on 2025-04-18 (BOQ_Nabinagar.xlsx)..."*
- Document content is generally more authoritative than chat opinions for factual data (numbers, criteria, deadlines)

### 11. Content deduplication

Same document may be shared multiple times in a group chat (re-shares, forwards). Detect duplicates by:
- SHA-256 hash of file content
- If duplicate detected, link second occurrence to the first's extracted content rather than re-extracting
- Store `duplicateOf: string | null` in metadata

## Scope Boundaries

**In scope (POC):**
- ZIP upload containing WhatsApp export (txt + media)
- PDF, DOCX, XLSX, JPG/PNG/WEBP parsing
- OCR + Vision fallback for images
- Link extracted content to chat timeline
- Split large documents into sub-chunks
- Markdown table representation for spreadsheets
- Parallel file extraction (5 concurrent)
- Content deduplication by file hash
- Error tolerance (skip unparseable files)

**Stretch goals (include if time permits):**
- Scanned PDF OCR — since Tesseract is already included for images, scanned PDFs can reuse the same OCR path (if `pdf-parse` returns < 20 chars, render pages to images via `pdf-to-img` and OCR)
- `.doc` legacy format support

**Out of scope:**
- Video/audio transcription
- Standalone document uploads (not from WhatsApp)
- Real-time media processing (all happens during ingest)
- Editing or annotating extracted content

## Edge Cases to Handle

1. **Export without media** — ZIP contains only `.txt`. Detect this (no media files found), skip `MEDIA_EXTRACTION` phase, proceed normally.
2. **Password-protected PDF/XLSX** — `pdf-parse` and `exceljs` will throw. Catch, log, skip the file.
3. **Corrupted/truncated files** — WhatsApp downloads sometimes fail mid-transfer. Wrap each extraction in try/catch.
4. **Very large documents** (100+ page PDF, 10K+ row Excel) — Cap extraction at first 50 pages / 5000 rows for POC. Log a warning that content was truncated.
5. **Non-Latin scripts** — Tesseract supports Hindi/Devanagari (relevant for KCPL domain). Load appropriate language packs: `eng+hin`.
6. **Mixed content PDFs** — PDFs with both text and images (e.g., engineering drawings with annotations). Extract text layer; if pages are image-only, OCR them.
7. **Multiple `.txt` files in ZIP** — Some exports produce multiple chat parts. Find the largest `.txt` or concatenate them in filename order.
8. **WhatsApp "View once" media** — These are never included in exports. No action needed.

## Resolved Questions

1. **Where do documents come from?** → WhatsApp media exports only (not standalone uploads)
2. **Upload UX?** → ZIP file upload
3. **Image parsing depth?** → OCR + Vision fallback
4. **How to link to chat?** → Match media files to `<Media omitted>` messages by timestamp/filename, inject extracted text at that point in the conversation
5. **Pipeline approach?** → Pre-parse + inject, with splitting for large documents (>1000 words)
6. **Table representation?** → Markdown tables with headers preserved — best for LLM reasoning
7. **Error handling?** → Tolerant: skip unparseable files, don't fail the ingest
8. **Deduplication?** → SHA-256 hash of file content, link duplicates to first occurrence
