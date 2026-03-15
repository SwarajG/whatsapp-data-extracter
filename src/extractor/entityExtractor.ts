import type { ChatEntityConfig } from './entityDiscovery';

export interface ExtractedEntities {
  projectNames: string[];
  companyNames: string[];
  monetaryValues: string[];
}

// Monetary value regex — matches any number followed by common currency units
// Units are injected from the entity config (e.g. "Cr", "USD", "EUR")
// Falls back to a broad set if config has no units
const DEFAULT_MONETARY_UNITS = ['Cr', 'Crore', 'crore', 'Lakh', 'lakh', 'INR', 'Rs', 'USD', 'EUR', 'K', 'M', 'B'];

function buildMonetaryRegex(units: string[]): RegExp {
  // Sort longest-first so "Crore" matches before "Cr" in the same text
  const sorted = [...units].sort((a, b) => b.length - a.length);
  const unitPattern = sorted.map(escapeRegex).join('|');
  return new RegExp(`(\\d+(?:,\\d+)*(?:\\.\\d+)?)\\s*(${unitPattern})`, 'g');
}

// Module-level compiled patterns — re-initialized by initExtractor
let PROJECT_PATTERNS: Array<{ canonical: string; patterns: RegExp[] }> = [];
let COMPANY_PATTERNS: Array<{ canonical: string; patterns: RegExp[] }> = [];
let VALUE_REGEX: RegExp = buildMonetaryRegex(DEFAULT_MONETARY_UNITS);

/**
 * Initializes the extractor with per-chat entity patterns.
 * Call once at ingest/query time for a specific chatId.
 * All entity names are safely escaped before building RegExp objects (ReDoS guard).
 */
export function initExtractor(entityConfig: ChatEntityConfig): void {
  PROJECT_PATTERNS = buildPatterns(entityConfig.projectNames);
  COMPANY_PATTERNS = buildPatterns(entityConfig.companyNames);
  const units =
    entityConfig.monetaryUnitLiterals.length > 0
      ? entityConfig.monetaryUnitLiterals
      : DEFAULT_MONETARY_UNITS;
  VALUE_REGEX = buildMonetaryRegex(units);
}

function buildPatterns(
  names: string[]
): Array<{ canonical: string; patterns: RegExp[] }> {
  return names.map((name) => ({
    canonical: name,
    patterns: [new RegExp(`\\b${escapeRegex(name)}\\b`, 'i')],
  }));
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts project names, company names, and monetary values from text.
 * Returns arrays of canonical names (deduped).
 */
export function extractEntities(text: string): ExtractedEntities {
  const projectNames = matchCanonicals(text, PROJECT_PATTERNS);
  const companyNames = matchCanonicals(text, COMPANY_PATTERNS);
  const monetaryValues = extractValues(text);

  return { projectNames, companyNames, monetaryValues };
}

function matchCanonicals(
  text: string,
  patterns: Array<{ canonical: string; patterns: RegExp[] }>
): string[] {
  const found = new Set<string>();
  for (const { canonical, patterns: regexes } of patterns) {
    for (const re of regexes) {
      if (re.test(text)) {
        found.add(canonical);
        break;
      }
    }
  }
  return [...found];
}

function extractValues(text: string): string[] {
  const values: string[] = [];
  const re = new RegExp(VALUE_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const num = match[1].replace(/,/g, '');
    const unit = match[2];
    values.push(`${num} ${unit}`);
  }
  return [...new Set(values)];
}
