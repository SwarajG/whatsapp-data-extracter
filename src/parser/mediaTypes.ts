/** Result of parsing a single media file */
export interface MediaParseResult {
  /** Original file path */
  filePath: string;
  /** Original filename (basename) */
  fileName: string;
  /** Type of content source */
  sourceType: 'document' | 'image';
  /** Extracted text content (markdown for tables) */
  text: string;
  /** Sub-source identifier, e.g. "Sheet: Summary" or "Page 3" */
  subSource?: string;
  /** Confidence score 0-1 (from OCR or parse quality) */
  confidence: number;
  /** Parser used */
  parsedWith: 'pdfjs-dist' | 'mammoth' | 'exceljs' | 'claude-vision';
}

/** A file that failed to parse */
export interface MediaParseError {
  filePath: string;
  fileName: string;
  error: string;
}

export type MediaParseOutcome =
  | { ok: true; results: MediaParseResult[] }
  | { ok: false; error: MediaParseError };
