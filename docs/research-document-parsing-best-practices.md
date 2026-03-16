# Document Parsing Best Practices for Node.js TypeScript

Research findings for the WhatsApp Chat RAG media parsing pipeline.

**Date:** 2026-03-15
**Context:** Node.js + TypeScript (CommonJS, ES2020 target, esModuleInterop: true)
**Sources:** Context7 official docs (mammoth, exceljs), Anthropic API documentation, library READMEs, and established community patterns.

---

## 1. pdfjs-dist (Mozilla PDF.js for Node.js)

### Correct Import for Node.js TypeScript

The single most common mistake is importing the wrong build. The browser build fails in Node.js because it expects DOM APIs. You must use the **legacy build** explicitly:

```typescript
// CORRECT: Use the legacy build for Node.js (no DOM dependency)
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

// For CommonJS (your tsconfig uses module: "commonjs"):
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

// WRONG - these will fail in Node.js:
// import * as pdfjsLib from 'pdfjs-dist';           // browser build
// import * as pdfjsLib from 'pdfjs-dist/build/pdf'; // also browser
```

**Worker setup for Node.js:** In Node.js, you do NOT need the worker file. Disable it explicitly to avoid errors:

```typescript
// Disable worker for Node.js (runs synchronously in main thread)
// This is fine for server-side processing
pdfjsLib.GlobalWorkerOptions.workerSrc = '';
// OR for newer versions:
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
// The legacy build handles this automatically in recent versions
```

### Per-Page Text Extraction (Minimal Working Example)

```typescript
import * as fs from 'fs';

// Use require for CommonJS compatibility
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');

interface PageContent {
  pageLabel: string;
  text: string;
  wordCount: number;
}

async function extractPdfText(
  filePath: string,
  maxPages: number = 50
): Promise<{ pages: PageContent[]; fullText: string }> {
  const data = new Uint8Array(fs.readFileSync(filePath));

  // Load document - disableAutoFetch reduces memory for large files
  const doc = await pdfjsLib.getDocument({
    data,
    // These options reduce memory usage:
    disableAutoFetch: true,
    disableStream: true,
  }).promise;

  const totalPages = Math.min(doc.numPages, maxPages);
  if (doc.numPages > maxPages) {
    console.warn(
      `PDF has ${doc.numPages} pages, processing only first ${maxPages}`
    );
  }

  const pages: PageContent[] = [];

  // IMPORTANT: Process one page at a time and cleanup to manage memory
  for (let i = 1; i <= totalPages; i++) {
    const page = await doc.getPage(i);

    try {
      const textContent = await page.getTextContent();

      // Assemble text with position-aware line breaks
      const text = assembleTextWithLineBreaks(textContent);
      const wordCount = text.split(/\s+/).filter(Boolean).length;

      pages.push({
        pageLabel: `Page ${i}`,
        text,
        wordCount,
      });
    } finally {
      // CRITICAL: Release page resources to prevent memory leaks
      page.cleanup();
    }
  }

  // Release document resources
  await doc.cleanup();
  await doc.destroy();

  const fullText = pages.map((p) => `--- ${p.pageLabel} ---\n${p.text}`).join('\n\n');
  return { pages, fullText };
}

/**
 * Assembles text items from getTextContent() into readable text.
 *
 * getTextContent() returns an array of items with x/y positions.
 * Items on the same line have similar y-values (transform[5]).
 * Large y-gaps indicate paragraph breaks; small gaps indicate line breaks.
 */
function assembleTextWithLineBreaks(textContent: any): string {
  const items = textContent.items;
  if (!items.length) return '';

  const lines: string[] = [];
  let currentLine = '';
  let lastY: number | null = null;

  for (const item of items) {
    if (!item.str) continue;

    const y = item.transform[5]; // y-position

    if (lastY !== null) {
      const yDiff = Math.abs(lastY - y);

      if (yDiff > 2) {
        // New line detected (y-position changed)
        lines.push(currentLine.trim());
        currentLine = '';

        // Large gap = paragraph break
        if (yDiff > 15) {
          lines.push('');
        }
      } else {
        // Same line - add space between items if needed
        if (currentLine && !currentLine.endsWith(' ') && !item.str.startsWith(' ')) {
          currentLine += ' ';
        }
      }
    }

    currentLine += item.str;
    lastY = y;
  }

  if (currentLine.trim()) {
    lines.push(currentLine.trim());
  }

  return lines.join('\n');
}
```

### Handling Password-Protected PDFs

```typescript
async function parsePdfSafe(filePath: string): Promise<ParseResult> {
  try {
    const result = await extractPdfText(filePath);
    // Detect scanned PDFs (very little text extracted)
    const totalWords = result.pages.reduce((sum, p) => sum + p.wordCount, 0);
    if (totalWords < 10 && result.pages.length > 0) {
      return {
        ok: true,
        doc: {
          filename: path.basename(filePath),
          sourceType: 'pdf',
          text: '[Scanned PDF - text extraction limited]',
          pages: result.pages,
          confidence: 0.1,
          extractionMethod: 'text',
        },
      };
    }
    return {
      ok: true,
      doc: {
        filename: path.basename(filePath),
        sourceType: 'pdf',
        text: result.fullText,
        pages: result.pages,
        confidence: 0.95,
        extractionMethod: 'text',
      },
    };
  } catch (error: any) {
    // Password-protected PDF
    if (error.name === 'PasswordException' || error.message?.includes('password')) {
      return {
        ok: false,
        filename: path.basename(filePath),
        error: 'Password-protected PDF - cannot extract text',
      };
    }
    // Corrupt or unreadable PDF
    if (error.name === 'InvalidPDFException' || error.message?.includes('Invalid PDF')) {
      return {
        ok: false,
        filename: path.basename(filePath),
        error: 'Invalid or corrupt PDF file',
      };
    }
    throw error; // Re-throw unexpected errors
  }
}
```

### Common Pitfalls

1. **Wrong build import** -- the #1 issue. Always use `pdfjs-dist/legacy/build/pdf.js` for Node.js.
2. **Memory leaks on large PDFs** -- you MUST call `page.cleanup()` after processing each page and `doc.destroy()` when done. Without this, processing a 200-page PDF can consume 500MB+.
3. **Missing line breaks** -- `getTextContent()` returns flat text items without line break information. You must reconstruct line/paragraph breaks from the y-position in `item.transform[5]`. The naive approach of just concatenating `.str` values produces a wall of text.
4. **Worker file errors** -- in Node.js, the worker file path is either not needed or must be explicitly set to empty string. A missing worker file causes cryptic "Cannot find module" errors.
5. **TypeScript types** -- pdfjs-dist ships its own types, but they can be incomplete for the legacy build. You may need occasional `as any` casts.
6. **Buffer vs Uint8Array** -- `getDocument()` accepts `Uint8Array`, not `Buffer` directly. Always wrap: `new Uint8Array(buffer)`.

### Performance Tips

- Use `disableAutoFetch: true` and `disableStream: true` for server-side processing to reduce memory.
- Process pages sequentially (not `Promise.all`) to keep memory bounded. Each page can be 5-50MB in memory.
- For very large PDFs (100+ pages), consider a page limit (your plan uses 50).
- Call `page.cleanup()` in a `finally` block to guarantee cleanup even on errors.

---

## 2. mammoth (.docx to HTML)

### Minimal Working Example

```typescript
import * as mammoth from 'mammoth';
import * as fs from 'fs';

interface MammothResult {
  value: string;     // The generated HTML
  messages: Array<{  // Warnings during conversion
    type: string;
    message: string;
  }>;
}

async function parseDocx(filePath: string): Promise<string> {
  const buffer = fs.readFileSync(filePath);

  const options: mammoth.Options = {
    // Style mappings for business documents
    styleMap: [
      // Map common Word styles to semantic HTML
      "p[style-name='Title'] => h1:fresh",
      "p[style-name='Heading 1'] => h1:fresh",
      "p[style-name='Heading 2'] => h2:fresh",
      "p[style-name='Heading 3'] => h3:fresh",
      "p[style-name='Heading 4'] => h4:fresh",
      // Indian business docs often use these styles
      "p[style-name='List Paragraph'] => li:fresh",
      "p[style-name='TOC Heading'] => h2:fresh",
      // Tables are handled automatically by mammoth
    ],
  };

  const result: MammothResult = await mammoth.convertToHtml(
    { buffer },
    options
  );

  // Log any conversion warnings
  for (const msg of result.messages) {
    if (msg.type === 'warning') {
      console.warn(`mammoth warning: ${msg.message}`);
    }
  }

  return result.value;
}
```

### Input Types (Node.js)

```typescript
// From file path:
await mammoth.convertToHtml({ path: '/path/to/doc.docx' });

// From buffer (preferred for pipeline use - file already in memory):
const buffer = fs.readFileSync(filePath);
await mammoth.convertToHtml({ buffer });
```

### Style Map Syntax Reference

The style map is a list of rules in the format `source => target`:

```
p[style-name='...'] => h1:fresh     # Paragraph with style name
r[style-name='...'] => em           # Run (inline) with style name
b => strong                          # Bold text (default)
i => em                              # Italic text (default)
u => u                               # Underline
strike => s                          # Strikethrough
p:unordered-list(1) => ul > li:fresh # Unordered list level 1
p:ordered-list(1) => ol > li:fresh   # Ordered list level 1
```

The `:fresh` suffix means "start a new element" rather than appending to the previous one of the same type. Always use `:fresh` for headings.

### Table Handling

Mammoth converts Word tables to `<table>` HTML elements automatically. There is no configuration needed. However:

- **Tables are rendered as basic HTML** -- no `<thead>`, just `<tr>/<td>` elements
- The first row is NOT automatically marked as a header
- Cell merging in Word is preserved as `colspan`/`rowspan` attributes
- Nested tables are supported but produce messy HTML

### What mammoth Loses from .docx

This is critical to understand for a RAG pipeline:

| Feature | Preserved | Lost |
|---|---|---|
| Paragraph text | Yes | -- |
| Bold, italic, underline | Yes | -- |
| Headings (by style name) | Yes | -- |
| Tables (basic structure) | Yes | Complex formatting |
| Ordered/unordered lists | Yes | -- |
| Hyperlinks | Yes | -- |
| Images (embedded) | Yes (as base64 data URIs) | -- |
| **Page breaks** | **No** | Completely lost |
| **Headers/footers** | **No** | Completely lost |
| **Font names, sizes, colors** | **No** | By design |
| **Columns layout** | **No** | Flattened to single column |
| **Text boxes** | **No** | Content lost entirely |
| **Comments** | **No** | Lost |
| **Track changes** | **No** | Only accepted text kept |
| **Exact spacing/alignment** | **No** | By design |
| **Background shading** | **No** | By design |

For a RAG pipeline, the losses are acceptable because you are extracting semantic content, not visual layout. The main risk is **text boxes** -- some business documents put key information in text boxes, and mammoth silently drops them.

### Common Pitfalls

1. **Security warning** -- mammoth performs NO sanitization. If you display the HTML output in a browser, sanitize it first (DOMPurify). For RAG (converting to markdown then embedding), this is less relevant.
2. **Text boxes are silently dropped** -- no warning, no error. Content in text boxes vanishes.
3. **.doc files (old format) are NOT supported** -- only .docx. Detect by extension and skip with a warning.
4. **Style names are case-sensitive** -- `'Heading 1'` is not `'heading 1'`. Check the actual style names in the document.
5. **Image handling** -- by default, images are converted to base64 data URIs in `<img>` tags. For RAG, you likely want to skip images (they are useless as text). Use `convertToHtml({...}, { convertImage: mammoth.images.imgElement(() => ({ src: '' })) })` to strip them.

### Performance Tips

- mammoth is fast -- a typical business doc (10-50 pages) converts in under 1 second.
- Use `{ buffer }` input instead of `{ path }` if the file is already loaded.
- For very large documents, memory usage is proportional to document size. There is no streaming mode.

---

## 3. turndown (HTML to Markdown) + turndown-plugin-gfm

### Correct Initialization with GFM Plugin

This is the #1 source of confusion. The plugin must be initialized correctly:

```typescript
import TurndownService from 'turndown';
// turndown-plugin-gfm has no default export -- use named imports
import { gfm, tables, strikethrough } from 'turndown-plugin-gfm';

// Create the service
const turndownService = new TurndownService({
  headingStyle: 'atx',        // Use # for headings (not underline style)
  codeBlockStyle: 'fenced',   // Use ``` for code blocks
  bulletListMarker: '-',       // Use - for unordered lists
  emDelimiter: '*',            // Use * for emphasis
});

// Use the full GFM plugin (includes tables + strikethrough + task lists)
turndownService.use(gfm);

// OR use individual plugins:
// turndownService.use(tables);
// turndownService.use(strikethrough);

// Convert HTML to markdown
const markdown = turndownService.turndown(htmlString);
```

### CommonJS Import (for your project)

Since your project uses `module: "commonjs"` with `esModuleInterop: true`:

```typescript
import TurndownService from 'turndown';
// This import pattern works with esModuleInterop
const turndownPluginGfm = require('turndown-plugin-gfm');

const turndownService = new TurndownService({ headingStyle: 'atx' });
turndownService.use(turndownPluginGfm.gfm);
```

### Custom Rules for Heading Hierarchy

```typescript
// Ensure heading hierarchy is preserved clearly
// This adds blank lines around headings for better markdown readability
turndownService.addRule('headingSpacing', {
  filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  replacement: function (content: string, node: any) {
    const level = parseInt(node.nodeName.charAt(1), 10);
    const prefix = '#'.repeat(level);
    // Add blank lines before and after headings
    return `\n\n${prefix} ${content.trim()}\n\n`;
  },
});
```

### Complete docx-to-Markdown Pipeline

```typescript
import * as mammoth from 'mammoth';
import TurndownService from 'turndown';
const turndownPluginGfm = require('turndown-plugin-gfm');

function createTurndownService(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });

  // Enable GFM tables
  service.use(turndownPluginGfm.gfm);

  // Strip images (not useful as text in RAG)
  service.addRule('stripImages', {
    filter: 'img',
    replacement: () => '',
  });

  return service;
}

async function parseDocxToMarkdown(filePath: string): Promise<string> {
  const buffer = fs.readFileSync(filePath);

  const result = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: [
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='Heading 1'] => h1:fresh",
        "p[style-name='Heading 2'] => h2:fresh",
        "p[style-name='Heading 3'] => h3:fresh",
      ],
    }
  );

  const turndown = createTurndownService();
  const markdown = turndown.turndown(result.value);

  return markdown;
}
```

### Edge Cases

1. **Nested tables** -- turndown-plugin-gfm does NOT handle nested tables well. It will attempt to render them, but the output is garbled. For RAG purposes, this is acceptable since nested tables are rare in WhatsApp-shared business docs.
2. **Tables with no header row** -- GFM markdown tables require a header row. The plugin uses the first `<tr>` as the header. If the HTML table has no `<thead>`, the first data row becomes the header, which may be wrong.
3. **Wide tables** -- tables with many columns produce very long markdown lines. This is fine for RAG embedding but may look bad in display.
4. **Empty cells** -- rendered as empty markdown cells (`| |`), which is correct.

### Common Pitfalls

1. **Import confusion** -- `turndown` has a default export, but `turndown-plugin-gfm` uses named exports only. Mixing them up causes "use is not a function" or "gfm is not a function" errors.
2. **Plugin must be applied AFTER creating the service** -- calling `turndownService.use()` before the service is created is a common mistake.
3. **TypeScript types** -- install `@types/turndown`. The gfm plugin has no official types; you may need a declaration file:
   ```typescript
   // src/types/turndown-plugin-gfm.d.ts
   declare module 'turndown-plugin-gfm' {
     import TurndownService from 'turndown';
     export function gfm(service: TurndownService): void;
     export function tables(service: TurndownService): void;
     export function strikethrough(service: TurndownService): void;
   }
   ```

---

## 4. exceljs (.xlsx Parsing)

### Minimal Working Example

```typescript
import ExcelJS from 'exceljs';

interface SheetContent {
  sheetName: string;
  markdown: string;
  rowCount: number;
}

async function parseXlsx(filePath: string): Promise<SheetContent[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const sheets: SheetContent[] = [];

  workbook.eachSheet((worksheet, sheetId) => {
    // Skip hidden and very-hidden sheets
    if (worksheet.state === 'hidden' || worksheet.state === 'veryHidden') {
      return;
    }

    const markdown = worksheetToMarkdown(worksheet);
    if (markdown) {
      sheets.push({
        sheetName: worksheet.name,
        markdown,
        rowCount: worksheet.rowCount,
      });
    }
  });

  return sheets;
}
```

### Reading Merged Cells Correctly (cell.master Pattern)

This is one of the trickiest parts of exceljs. Merged cells share a "master" cell:

```typescript
function getCellDisplayValue(cell: ExcelJS.Cell): string {
  // For merged cells, the value lives on the master cell
  // cell.isMerged is true for non-master cells in a merge range
  // cell.master points to the master cell (or itself if not merged)
  const actualCell = cell.isMerged ? cell.master : cell;
  return formatCellValue(actualCell);
}
```

### Preserving Number Formats

Excel stores raw numbers but displays them with formatting. For RAG, you want the display string:

```typescript
function formatCellValue(cell: ExcelJS.Cell): string {
  if (cell.value === null || cell.value === undefined) {
    return '';
  }

  // Handle rich text (array of text runs)
  if (typeof cell.value === 'object' && 'richText' in cell.value) {
    return (cell.value as ExcelJS.CellRichTextValue).richText
      .map((rt) => rt.text)
      .join('');
  }

  // Handle hyperlinks
  if (typeof cell.value === 'object' && 'hyperlink' in cell.value) {
    return (cell.value as ExcelJS.CellHyperlinkValue).text || '';
  }

  // Handle formulas - use the cached result
  if (typeof cell.value === 'object' && 'formula' in cell.value) {
    const formulaVal = cell.value as ExcelJS.CellFormulaValue;
    if (formulaVal.result !== undefined) {
      return formatWithNumFmt(formulaVal.result, cell.numFmt);
    }
    return '';  // No cached result available
  }

  // Handle errors
  if (typeof cell.value === 'object' && 'error' in cell.value) {
    return '';  // Skip error cells
  }

  // Handle dates
  if (cell.value instanceof Date) {
    return cell.value.toLocaleDateString('en-IN');
  }

  // Handle numbers with format
  if (typeof cell.value === 'number') {
    return formatWithNumFmt(cell.value, cell.numFmt);
  }

  // Handle booleans
  if (typeof cell.value === 'boolean') {
    return cell.value ? 'Yes' : 'No';
  }

  return String(cell.value);
}

function formatWithNumFmt(value: any, numFmt?: string): string {
  if (typeof value !== 'number') return String(value ?? '');

  if (!numFmt) {
    // Default: use locale formatting for numbers
    return value.toLocaleString('en-IN');
  }

  // Common Excel format patterns
  if (numFmt.includes('%')) {
    return (value * 100).toFixed(2) + '%';
  }
  if (numFmt.includes('$') || numFmt.includes('Rs') || numFmt.includes('₹')) {
    return '₹' + value.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (numFmt.includes('0.00')) {
    return value.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (numFmt.toLowerCase().includes('d') || numFmt.toLowerCase().includes('m') || numFmt.toLowerCase().includes('y')) {
    // Date format -- but value should already be a Date object
    // If it's a number here, it's an Excel serial date
    const date = excelSerialToDate(value);
    return date.toLocaleDateString('en-IN');
  }

  return value.toLocaleString('en-IN');
}

function excelSerialToDate(serial: number): Date {
  // Excel serial date: days since 1900-01-01 (with a known bug for 1900-02-29)
  const utcDays = Math.floor(serial - 25569);
  return new Date(utcDays * 86400 * 1000);
}
```

### Converting to Markdown Tables

```typescript
function worksheetToMarkdown(
  worksheet: ExcelJS.Worksheet,
  maxRows: number = 5000
): string {
  // Find actual data bounds (strip trailing empty rows/cols)
  const { lastDataRow, lastDataCol } = findDataBounds(worksheet);
  if (lastDataRow === 0) return '';  // Empty sheet

  const rows: string[][] = [];

  worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
    if (rowNumber > Math.min(lastDataRow, maxRows)) return;

    const cells: string[] = [];
    for (let col = 1; col <= lastDataCol; col++) {
      const cell = row.getCell(col);
      cells.push(getCellDisplayValue(cell));
    }
    rows.push(cells);
  });

  if (rows.length === 0) return '';

  // Build markdown table
  const lines: string[] = [];

  // Header row (first row of data)
  lines.push('| ' + rows[0].map(escapeMarkdownCell).join(' | ') + ' |');

  // Separator row
  lines.push('| ' + rows[0].map(() => '---').join(' | ') + ' |');

  // Data rows
  for (let i = 1; i < rows.length; i++) {
    lines.push('| ' + rows[i].map(escapeMarkdownCell).join(' | ') + ' |');
  }

  if (lastDataRow > maxRows) {
    lines.push(`\n*[Truncated: showing ${maxRows} of ${lastDataRow} rows]*`);
  }

  return lines.join('\n');
}

function escapeMarkdownCell(value: string): string {
  return value
    .replace(/\|/g, '\\|')    // Escape pipe characters
    .replace(/\n/g, ' ')       // Replace newlines with spaces
    .trim() || ' ';            // Empty cells need at least a space
}

function findDataBounds(worksheet: ExcelJS.Worksheet): {
  lastDataRow: number;
  lastDataCol: number;
} {
  let lastDataRow = 0;
  let lastDataCol = 0;

  worksheet.eachRow((row, rowNumber) => {
    row.eachCell((cell, colNumber) => {
      if (cell.value !== null && cell.value !== undefined && String(cell.value).trim() !== '') {
        lastDataRow = Math.max(lastDataRow, rowNumber);
        lastDataCol = Math.max(lastDataCol, colNumber);
      }
    });
  });

  return { lastDataRow, lastDataCol };
}
```

### Streaming Reader for Large Files

For files over ~50MB, use the streaming reader to avoid loading the entire workbook into memory:

```typescript
async function parseXlsxStreaming(filePath: string): Promise<SheetContent[]> {
  const workbookReader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    // Streaming options
    entries: 'emit',    // Emit worksheet events
    sharedStrings: 'cache',  // Cache shared strings (needed for correct values)
    hyperlinks: 'cache',
    styles: 'cache',    // Needed for numFmt
    worksheets: 'emit',
  });

  const sheets: SheetContent[] = [];

  for await (const worksheetReader of workbookReader) {
    const rows: string[][] = [];
    let maxCols = 0;

    for await (const row of worksheetReader) {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell: any, colNumber: number) => {
        cells.push(String(cell.value ?? ''));
        maxCols = Math.max(maxCols, colNumber);
      });
      rows.push(cells);

      // Safety valve
      if (rows.length >= 5000) break;
    }

    // Build markdown from rows...
    // (same as worksheetToMarkdown but from raw arrays)
  }

  return sheets;
}
```

**Caveat:** The streaming reader does NOT support merged cell detection (`cell.master`). If your documents have merged cells, you must use the full workbook reader. For the WhatsApp RAG POC, the full reader is recommended since business documents (BOQs, tenders) almost always have merged cells.

### Common Pitfalls

1. **Merged cells return null values** -- only the master cell has the value. Always check `cell.isMerged` and read from `cell.master`.
2. **Formula cells may have no result** -- if the workbook was never opened in Excel (e.g., programmatically generated), `cell.result` is undefined. Handle gracefully.
3. **Rich text values are objects, not strings** -- `cell.value` can be `{ richText: [{text: 'bold'}, {text: ' normal'}] }`. You must join the text parts.
4. **Hyperlink values are objects** -- `cell.value` can be `{ text: 'Click here', hyperlink: 'http://...' }`.
5. **Date values** -- Excel stores dates as serial numbers. ExcelJS converts them to JS `Date` objects, but only if the cell has a date number format. Otherwise you get a raw number.
6. **Row/column indices are 1-based** -- not 0-based like arrays. `row.getCell(1)` is column A.
7. **worksheet.state** -- Check `'visible'`, `'hidden'`, or `'veryHidden'`. Only process visible sheets for RAG.

### Performance Tips

- The full workbook reader loads everything into memory. For a 10MB Excel file, expect ~50-100MB memory usage.
- Use the streaming reader only if files exceed ~50MB AND you do not need merged cell support.
- Strip trailing empty rows/columns before converting to markdown to avoid massive sparse tables.
- Cap rows per sheet (5000 is reasonable for RAG -- more than that and the content is too large to embed meaningfully).

---

## 5. Claude Vision API for Image Text Extraction

### Correct API Format (TypeScript with Anthropic SDK)

```typescript
import Anthropic from '@anthropic-ai/sdk';
import * as fs from 'fs';
import * as path from 'path';

const client = new Anthropic(); // Uses ANTHROPIC_API_KEY env var

// Supported image types for Vision
const VISION_MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

// Size constraints
const MAX_IMAGE_SIZE_BYTES = 20 * 1024 * 1024;  // 20MB per image
const MAX_IMAGE_DIMENSION = 8000;                 // 8000px on longest side
// Recommended: images under 1568px on longest side for best performance
// (larger images are downscaled internally, wasting tokens)
```

### Base64 Image Submission (Preferred for Local Files)

```typescript
async function extractTextFromImage(
  filePath: string
): Promise<{ text: string; confidence: number }> {
  const ext = path.extname(filePath).toLowerCase();
  const mediaType = VISION_MEDIA_TYPES[ext];
  if (!mediaType) {
    throw new Error(`Unsupported image type: ${ext}`);
  }

  const imageBuffer = fs.readFileSync(filePath);

  // Check file size
  if (imageBuffer.length > MAX_IMAGE_SIZE_BYTES) {
    throw new Error(`Image exceeds 20MB limit: ${imageBuffer.length} bytes`);
  }

  const base64Data = imageBuffer.toString('base64');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data: base64Data,
            },
          },
          {
            type: 'text',
            text: EXTRACTION_PROMPT,
          },
        ],
      },
    ],
  });

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n');

  // Estimate confidence based on response characteristics
  const confidence = text.length > 20 ? 0.85 : 0.3;

  return { text, confidence };
}
```

### Best Prompt for Business Document Extraction

```typescript
const EXTRACTION_PROMPT = `Extract ALL text content from this image. This is a business document shared in a WhatsApp group chat (likely related to BOQ tenders, project bids, or engineering specifications).

Instructions:
1. Extract every piece of text visible in the image, preserving the structure.
2. For tables: reproduce them as markdown tables with proper headers and alignment.
3. For forms/invoices: preserve field labels and their values.
4. For handwritten text: transcribe as accurately as possible, noting "[handwritten]" where applicable.
5. For Hindi/Devanagari text: transliterate to English if mixed with English content, otherwise preserve in Hindi.
6. For screenshots of emails/chats: preserve the sender, timestamp, and message content.
7. If the image contains a photograph (not a document), describe what is shown briefly.
8. Preserve numbers exactly as shown (do not round or reformat).

Output the extracted text directly without any preamble or explanation. If the image contains no readable text, respond with "[No readable text in image]".`;
```

### Rate Limiting and Retry Pattern

```typescript
import { setTimeout } from 'timers/promises';

interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

const DEFAULT_RETRY: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
};

async function extractWithRetry(
  filePath: string,
  options: RetryOptions = DEFAULT_RETRY
): Promise<{ text: string; confidence: number }> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
    try {
      return await extractTextFromImage(filePath);
    } catch (error: any) {
      lastError = error;

      // Check if retryable
      const status = error.status || error.statusCode;
      const isRateLimited = status === 429;
      const isOverloaded = status === 529;
      const isServerError = status >= 500 && status < 600;

      if (!isRateLimited && !isOverloaded && !isServerError) {
        throw error; // Non-retryable error (400, 401, etc.)
      }

      if (attempt === options.maxRetries) break;

      // Exponential backoff with jitter
      const delay = Math.min(
        options.baseDelayMs * Math.pow(2, attempt) + Math.random() * 1000,
        options.maxDelayMs
      );

      // Use retry-after header if available (rate limit responses)
      const retryAfter = error.headers?.['retry-after'];
      const waitMs = retryAfter
        ? parseInt(retryAfter, 10) * 1000
        : delay;

      console.warn(
        `Vision API attempt ${attempt + 1} failed (${status}), ` +
        `retrying in ${Math.round(waitMs / 1000)}s...`
      );
      await setTimeout(waitMs);
    }
  }

  throw lastError;
}
```

### Vision Budget Management

```typescript
import pLimit from 'p-limit';

const visionLimit = pLimit(2); // Max 2 concurrent Vision calls
let visionCallCount = 0;

async function parseImageWithBudget(
  filePath: string,
  maxCalls: number = 20
): Promise<ParseResult> {
  const filename = path.basename(filePath);

  // Skip small files (likely stickers/emojis)
  const stat = fs.statSync(filePath);
  if (stat.size < 50 * 1024) {
    return {
      ok: false,
      filename,
      error: 'Skipped: file too small (likely sticker/emoji)',
    };
  }

  // Check budget
  if (visionCallCount >= maxCalls) {
    return {
      ok: false,
      filename,
      error: `Skipped: Vision API budget exhausted (${maxCalls} calls)`,
    };
  }

  visionCallCount++;

  try {
    const { text, confidence } = await visionLimit(() =>
      extractWithRetry(filePath)
    );

    return {
      ok: true,
      doc: {
        filename,
        sourceType: 'image',
        text,
        confidence,
        extractionMethod: 'vision',
      },
    };
  } catch (error: any) {
    return {
      ok: false,
      filename,
      error: `Vision extraction failed: ${error.message}`,
    };
  }
}
```

### Image Size and Format Constraints

| Constraint | Value |
|---|---|
| Max file size | 20 MB per image |
| Max dimension | 8,000 x 8,000 px |
| Optimal dimension | Under 1,568px on longest side (larger images are auto-downscaled, wasting input tokens) |
| Supported formats | JPEG, PNG, GIF, WebP |
| NOT supported | BMP, TIFF, SVG, HEIC |
| Token cost | Roughly proportional to image dimensions after downscaling |

### Common Pitfalls

1. **media_type must be exact** -- `'image/jpeg'` not `'image/jpg'`. Use a lookup map.
2. **Large images waste tokens** -- a 4000x3000 image is downscaled internally to ~1568px, but you still pay for the original token estimate. Resize before sending if you want to save costs.
3. **Base64 increases payload size by ~33%** -- a 10MB image becomes ~13MB in the API request. Factor this into timeout settings.
4. **No PDF support via Vision** -- you cannot send a PDF directly as an image. Render PDF pages to images first (requires `canvas` npm package with pdfjs-dist).
5. **Rate limits are per-account, not per-key** -- multiple API keys on the same account share limits.
6. **The `temperature` setting matters** -- for text extraction, use `temperature: 0` for deterministic output (consistent with your existing Claude setup in `claudeClient.ts`).

### Performance Tips

- Process images concurrently but with a low limit (2-3) to stay within rate limits.
- Skip files under 50KB (stickers, emojis, thumbnails).
- Use Claude Haiku for image OCR if cost is a concern and accuracy on simple documents is acceptable. Use Sonnet for complex documents (tables, handwriting, mixed Hindi/English).
- Cache Vision results by file hash if re-ingest is common.

---

## Summary: NPM Install Command

For the POC (Vision-only for images, no Tesseract):

```bash
npm install pdfjs-dist mammoth turndown turndown-plugin-gfm exceljs yauzl p-limit
npm install -D @types/yauzl @types/turndown
```

## Summary: Type Declaration Needed

Create `src/types/turndown-plugin-gfm.d.ts`:

```typescript
declare module 'turndown-plugin-gfm' {
  import TurndownService from 'turndown';
  export function gfm(service: TurndownService): void;
  export function tables(service: TurndownService): void;
  export function strikethrough(service: TurndownService): void;
  export function taskListItems(service: TurndownService): void;
}
```

## Quick Reference: Error Types to Catch

| Library | Error | Meaning |
|---|---|---|
| pdfjs-dist | `PasswordException` | Password-protected PDF |
| pdfjs-dist | `InvalidPDFException` | Corrupt PDF file |
| mammoth | Generic error | Usually corrupt/invalid .docx |
| exceljs | `Error: File not found` | Path issue |
| exceljs | `Error: Unsupported file type` | Not a valid .xlsx |
| Anthropic SDK | `status: 429` | Rate limited |
| Anthropic SDK | `status: 529` | API overloaded |
| Anthropic SDK | `status: 400` | Bad request (wrong media_type, too large) |
