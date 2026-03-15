import { PROJECT_ALIASES, COMPANY_ALIASES } from './dictionaries';

export interface ExtractedEntities {
  projectNames: string[];
  companyNames: string[];
  monetaryValues: string[];
}

// Indian currency value regex
const VALUE_REGEX =
  /(\d+(?:,\d+)*(?:\.\d+)?)\s*(Cr|Crore|crore|Lakh|lakh|INR|Rs\.?)/g;

// Pre-compile all patterns at module load time for performance
const PROJECT_PATTERNS: Array<{ canonical: string; patterns: RegExp[] }> =
  buildPatterns(PROJECT_ALIASES);

const COMPANY_PATTERNS: Array<{ canonical: string; patterns: RegExp[] }> =
  buildPatterns(COMPANY_ALIASES);

function buildPatterns(
  aliases: Record<string, string[]>
): Array<{ canonical: string; patterns: RegExp[] }> {
  return Object.entries(aliases).map(([canonical, aliasList]) => ({
    canonical,
    patterns: aliasList.map(
      (alias) => new RegExp(`\\b${escapeRegex(alias)}\\b`, 'i')
    ),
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
        break; // no need to test other aliases for the same canonical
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
    // Normalize: "2,800 Cr" → "2800 Cr"
    const num = match[1].replace(/,/g, '');
    const unit = normalizeUnit(match[2]);
    values.push(`${num} ${unit}`);
  }
  return [...new Set(values)];
}

function normalizeUnit(unit: string): string {
  const u = unit.toLowerCase().replace('.', '');
  if (u === 'crore' || u === 'cr') return 'Cr';
  if (u === 'lakh') return 'Lakh';
  if (u === 'inr' || u === 'rs') return 'INR';
  return unit;
}
