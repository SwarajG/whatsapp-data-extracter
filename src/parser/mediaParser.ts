import * as fs from 'fs';
import * as path from 'path';
import Anthropic from '@anthropic-ai/sdk';
import * as mammoth from 'mammoth';
import TurndownService from 'turndown';
import ExcelJS from 'exceljs';
import { config } from '../config';
import type { MediaParseResult, MediaParseOutcome } from './mediaTypes';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfjsLib = require('pdfjs-dist/legacy/build/pdf.mjs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const turndownPluginGfm = require('turndown-plugin-gfm');

// Suppress noisy pdfjs warnings (e.g. "TT: undefined function: 32")
if (typeof pdfjsLib.setVerbosityLevel === 'function') {
  pdfjsLib.setVerbosityLevel(0); // ERRORS only
}

// ── PDF Parser ──────────────────────────────────────────────────────────────

export async function parsePdf(filePath: string): Promise<MediaParseOutcome> {
  const fileName = path.basename(filePath);
  try {
    // Skip very large PDFs (likely scanned engineering drawings)
    const fileSize = fs.statSync(filePath).size;
    const maxSizeBytes = config.maxPdfSizeMb * 1024 * 1024;
    if (fileSize > maxSizeBytes) {
      console.warn(`[MediaParser] PDF ${fileName} too large (${(fileSize / 1024 / 1024).toFixed(1)}MB > ${config.maxPdfSizeMb}MB), skipping`);
      return { ok: false, error: { filePath, fileName, error: `PDF too large (${(fileSize / 1024 / 1024).toFixed(0)}MB)` } };
    }

    const data = new Uint8Array(fs.readFileSync(filePath));
    const doc = await pdfjsLib.getDocument({
      data,
      disableAutoFetch: true,
      disableStream: true,
      standardFontDataUrl: path.join(__dirname, '../../node_modules/pdfjs-dist/standard_fonts/'),
    }).promise;

    try {
      const maxPages = config.maxPdfPages;
      if (doc.numPages > maxPages) {
        console.warn(`[MediaParser] PDF ${fileName} has ${doc.numPages} pages (limit: ${maxPages}), skipping`);
        return { ok: false, error: { filePath, fileName, error: `PDF too many pages (${doc.numPages} > ${maxPages})` } };
      }
      const totalPages = doc.numPages;

      const results: MediaParseResult[] = [];

      for (let i = 1; i <= totalPages; i++) {
        const page = await doc.getPage(i);
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const textContent = await page.getTextContent() as any;
          const text = assembleTextFromPdf(textContent);
          if (text.trim()) {
            results.push({
              filePath,
              fileName,
              sourceType: 'document',
              text: `📄 [Document: ${fileName}, Page ${i} of ${doc.numPages}]\n${text}`,
              subSource: `Page ${i}`,
              confidence: 0.95,
              parsedWith: 'pdfjs-dist',
            });
          }
        } finally {
          page.cleanup();
        }
      }

      if (results.length === 0) {
        return { ok: true, results: [{ filePath, fileName, sourceType: 'document', text: `📄 [Document: ${fileName}]\n[Scanned PDF - no extractable text]`, confidence: 0.1, parsedWith: 'pdfjs-dist' }] };
      }

      return { ok: true, results };
    } finally {
      await doc.cleanup();
      await doc.destroy();
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('password') || msg.includes('Password')) {
      return { ok: false, error: { filePath, fileName, error: 'Password-protected PDF' } };
    }
    return { ok: false, error: { filePath, fileName, error: `PDF parse failed: ${msg}` } };
  }
}

/** Reconstruct readable text from PDF text content items using y-position */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function assembleTextFromPdf(textContent: any): string {
  const items = textContent.items;
  if (!items.length) return '';

  const lines: string[] = [];
  let currentLine = '';
  let lastY: number | null = null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const item of items as any[]) {
    if (!item.str) continue;
    const y = item.transform[5];

    if (lastY !== null) {
      const yDiff = Math.abs(lastY - y);
      if (yDiff > 2) {
        lines.push(currentLine.trim());
        currentLine = '';
        if (yDiff > 15) lines.push(''); // paragraph break
      } else if (currentLine && !currentLine.endsWith(' ') && !item.str.startsWith(' ')) {
        currentLine += ' ';
      }
    }

    currentLine += item.str;
    lastY = y;
  }

  if (currentLine.trim()) lines.push(currentLine.trim());
  return lines.join('\n');
}

// ── DOCX Parser ─────────────────────────────────────────────────────────────

const turndownService = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});
turndownService.use(turndownPluginGfm.gfm);
// Strip embedded images — not useful as text
turndownService.addRule('stripImages', {
  filter: 'img',
  replacement: () => '',
});

export async function parseDocx(filePath: string): Promise<MediaParseOutcome> {
  const fileName = path.basename(filePath);
  try {
    const buffer = fs.readFileSync(filePath);
    const result = await mammoth.convertToHtml({ buffer });

    for (const msg of result.messages) {
      if (msg.type === 'warning' && !msg.message.includes('Unrecognised paragraph style')) {
        console.warn(`[MediaParser] mammoth warning for ${fileName}: ${msg.message}`);
      }
    }

    const markdown = turndownService.turndown(result.value);
    if (!markdown.trim()) {
      return { ok: true, results: [{ filePath, fileName, sourceType: 'document', text: `📄 [Document: ${fileName}]\n[Empty document]`, confidence: 0.5, parsedWith: 'mammoth' }] };
    }

    return {
      ok: true,
      results: [{
        filePath,
        fileName,
        sourceType: 'document',
        text: `📄 [Document: ${fileName}]\n${markdown}`,
        confidence: 0.9,
        parsedWith: 'mammoth',
      }],
    };
  } catch (err: unknown) {
    return { ok: false, error: { filePath, fileName, error: `DOCX parse failed: ${err instanceof Error ? err.message : String(err)}` } };
  }
}

// ── Excel Parser ────────────────────────────────────────────────────────────

export async function parseXlsx(filePath: string): Promise<MediaParseOutcome> {
  const fileName = path.basename(filePath);
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);

    const results: MediaParseResult[] = [];
    const maxRows = 5000;

    for (const worksheet of workbook.worksheets) {
      if (worksheet.rowCount === 0) continue;

      const rows: string[][] = [];
      let headerRow: string[] | null = null;
      let rowCount = 0;

      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowCount >= maxRows) return;
        rowCount++;

        const cells: string[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        row.eachCell({ includeEmpty: true }, (cell: any) => {
          cells.push(cellToString(cell));
        });

        if (!headerRow && cells.some((c) => c.trim())) {
          headerRow = cells;
        }
        rows.push(cells);
      });

      if (rows.length === 0) continue;

      // Build markdown table
      const markdown = buildMarkdownTable(rows);
      const sheetLabel = worksheet.name || `Sheet${worksheet.id}`;

      if (rowCount >= maxRows) {
        console.warn(`[MediaParser] Excel sheet "${sheetLabel}" in ${fileName} truncated at ${maxRows} rows`);
      }

      results.push({
        filePath,
        fileName,
        sourceType: 'document',
        text: `📊 [Spreadsheet: ${fileName}, Sheet: ${sheetLabel}]\n${markdown}`,
        subSource: `Sheet: ${sheetLabel}`,
        confidence: 0.95,
        parsedWith: 'exceljs',
      });
    }

    if (results.length === 0) {
      return { ok: true, results: [{ filePath, fileName, sourceType: 'document', text: `📊 [Spreadsheet: ${fileName}]\n[Empty spreadsheet]`, confidence: 0.5, parsedWith: 'exceljs' }] };
    }

    return { ok: true, results };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('password') || msg.includes('encrypt')) {
      return { ok: false, error: { filePath, fileName, error: 'Password-protected spreadsheet' } };
    }
    return { ok: false, error: { filePath, fileName, error: `Excel parse failed: ${msg}` } };
  }
}

/** Convert an ExcelJS cell value to a display string */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cellToString(cell: any): string {
  const value = cell.value;
  if (value === null || value === undefined) return '';

  // Handle merged cells — read from master
  if (cell.isMerged && cell.master && cell.master !== cell) {
    return cellToString(cell.master);
  }

  // Handle rich text
  if (typeof value === 'object' && 'richText' in value) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return value.richText.map((rt: any) => rt.text).join('');
  }

  // Handle formula results
  if (typeof value === 'object' && 'result' in value) {
    return String(value.result ?? '');
  }

  // Handle hyperlinks
  if (typeof value === 'object' && 'hyperlink' in value) {
    return String(value.text ?? value.hyperlink ?? '');
  }

  // Handle dates
  if (value instanceof Date) {
    return value.toISOString().split('T')[0];
  }

  return String(value);
}

/** Build a markdown table from rows of cell strings */
function buildMarkdownTable(rows: string[][]): string {
  if (rows.length === 0) return '';

  // Normalize column count
  const maxCols = Math.max(...rows.map((r) => r.length));
  const normalized = rows.map((r) => {
    const padded = [...r];
    while (padded.length < maxCols) padded.push('');
    return padded;
  });

  const lines: string[] = [];

  // Header row
  lines.push('| ' + normalized[0].map((c) => c.replace(/\|/g, '\\|')).join(' | ') + ' |');
  lines.push('| ' + normalized[0].map(() => '---').join(' | ') + ' |');

  // Data rows
  for (let i = 1; i < normalized.length; i++) {
    lines.push('| ' + normalized[i].map((c) => c.replace(/\|/g, '\\|')).join(' | ') + ' |');
  }

  return lines.join('\n');
}

// ── Image Parser (Claude Vision) ────────────────────────────────────────────

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

const IMAGE_MEDIA_TYPES: Record<string, 'image/jpeg' | 'image/png' | 'image/webp'> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const VISION_PROMPT = `Describe what this image shows in the context of a business/project group chat. Extract any text, numbers, names, dates, or data visible. If it's a screenshot, transcribe the visible content. If it contains a table, format it as a markdown table. Be thorough but concise.`;

export async function parseImage(filePath: string): Promise<MediaParseOutcome> {
  const fileName = path.basename(filePath);
  const ext = path.extname(fileName).toLowerCase();
  const mediaType = IMAGE_MEDIA_TYPES[ext];

  if (!mediaType) {
    return { ok: false, error: { filePath, fileName, error: `Unsupported image type: ${ext}` } };
  }

  try {
    // Read and encode as base64
    const imageData = fs.readFileSync(filePath);

    // Skip very large images (>10MB)
    if (imageData.length > 10 * 1024 * 1024) {
      console.warn(`[MediaParser] Image ${fileName} too large (${(imageData.length / 1024 / 1024).toFixed(1)}MB), skipping`);
      return { ok: false, error: { filePath, fileName, error: 'Image too large (>10MB)' } };
    }

    const base64 = imageData.toString('base64');

    const message = await anthropic.messages.create({
      model: config.claudeModel,
      max_tokens: 1024,
      messages: [{
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: mediaType, data: base64 },
          },
          { type: 'text', text: VISION_PROMPT },
        ],
      }],
    });

    const textBlock = message.content.find((b) => b.type === 'text');
    const description = textBlock && 'text' in textBlock ? textBlock.text : '';

    if (!description.trim()) {
      return { ok: true, results: [{ filePath, fileName, sourceType: 'image', text: `🖼️ [Image: ${fileName}]\n[No content extracted]`, confidence: 0.3, parsedWith: 'claude-vision' }] };
    }

    return {
      ok: true,
      results: [{
        filePath,
        fileName,
        sourceType: 'image',
        text: `🖼️ [Image: ${fileName}, Vision description]\n${description}`,
        confidence: 0.85,
        parsedWith: 'claude-vision',
      }],
    };
  } catch (err: unknown) {
    return { ok: false, error: { filePath, fileName, error: `Vision API failed: ${err instanceof Error ? err.message : String(err)}` } };
  }
}

// ── Dispatcher ──────────────────────────────────────────────────────────────

/** Parse a media file based on its extension */
export async function parseMediaFile(filePath: string): Promise<MediaParseOutcome> {
  const ext = path.extname(filePath).toLowerCase();

  switch (ext) {
    case '.pdf':
      return parsePdf(filePath);
    case '.docx':
      return parseDocx(filePath);
    case '.xlsx':
    case '.xls':
      return parseXlsx(filePath);
    case '.jpg':
    case '.jpeg':
    case '.png':
    case '.webp':
      return parseImage(filePath);
    default:
      return { ok: false, error: { filePath, fileName: path.basename(filePath), error: `Unsupported file type: ${ext}` } };
  }
}

/** Check if a file extension is a parseable type (case-insensitive) */
export function isParseableExtension(ext: string): boolean {
  return ['.pdf', '.docx', '.xlsx', '.xls', '.jpg', '.jpeg', '.png', '.webp'].includes(ext.toLowerCase());
}
