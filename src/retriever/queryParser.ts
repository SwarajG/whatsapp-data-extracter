import { extractEntities } from '../extractor/entityExtractor';
import { tagTopics } from '../extractor/topicTagger';
import { config } from '../config';

export interface SearchQuery {
  rawText: string;
  detectedProjects: string[];
  detectedCompanies: string[];
  detectedTopics: string[];
  dateFrom: Date | null;
  dateTo: Date | null;
  topK: number;
  filterSender?: string;
}

// Month name → 0-based month index
const MONTH_MAP: Record<string, number> = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sep: 8, sept: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};

/**
 * Parses a natural language query into a structured SearchQuery.
 * Extracts entities, topics, and optional date filters.
 */
export function parseQuery(
  queryText: string,
  topK: number = config.retrievalTopK
): SearchQuery {
  const entities = extractEntities(queryText);
  const topics = tagTopics(queryText);
  const { dateFrom, dateTo } = extractDateRange(queryText);

  return {
    rawText: queryText,
    detectedProjects: entities.projectNames,
    detectedCompanies: entities.companyNames,
    detectedTopics: topics,
    dateFrom,
    dateTo,
    topK,
  };
}

/**
 * Attempts to extract a date range from natural language.
 * Handles patterns like:
 *   - "in July" / "in July 2025"
 *   - "between March and April 2025"
 *   - "Q1 2025", "Q2 2025"
 */
function extractDateRange(text: string): { dateFrom: Date | null; dateTo: Date | null } {
  const lower = text.toLowerCase();
  const currentYear = new Date().getFullYear();

  // Pattern: "between <month> and <month> [year]"
  const betweenMatch = lower.match(
    /between\s+(\w+)(?:\s+(\d{4}))?\s+and\s+(\w+)(?:\s+(\d{4}))?/
  );
  if (betweenMatch) {
    const [, month1, year1, month2, year2] = betweenMatch;
    const m1 = MONTH_MAP[month1];
    const m2 = MONTH_MAP[month2];
    if (m1 !== undefined && m2 !== undefined) {
      const y1 = year1 ? parseInt(year1, 10) : currentYear;
      const y2 = year2 ? parseInt(year2, 10) : y1;
      return {
        dateFrom: new Date(y1, m1, 1),
        dateTo: new Date(y2, m2 + 1, 0), // last day of m2
      };
    }
  }

  // Pattern: "in <month> [year]"
  const inMonthMatch = lower.match(/\bin\s+(\w+)(?:\s+(\d{4}))?/);
  if (inMonthMatch) {
    const [, monthName, yearStr] = inMonthMatch;
    const m = MONTH_MAP[monthName];
    if (m !== undefined) {
      const y = yearStr ? parseInt(yearStr, 10) : currentYear;
      return {
        dateFrom: new Date(y, m, 1),
        dateTo: new Date(y, m + 1, 0),
      };
    }
  }

  // Pattern: "Q1 2025", "Q2 2025", etc.
  const quarterMatch = lower.match(/q([1-4])\s+(\d{4})/);
  if (quarterMatch) {
    const quarter = parseInt(quarterMatch[1], 10);
    const year = parseInt(quarterMatch[2], 10);
    const startMonth = (quarter - 1) * 3;
    return {
      dateFrom: new Date(year, startMonth, 1),
      dateTo: new Date(year, startMonth + 3, 0),
    };
  }

  // Pattern: standalone year "2025"
  const yearMatch = lower.match(/\b(202[3-9]|203\d)\b/);
  if (yearMatch) {
    const year = parseInt(yearMatch[1], 10);
    return {
      dateFrom: new Date(year, 0, 1),
      dateTo: new Date(year, 11, 31),
    };
  }

  return { dateFrom: null, dateTo: null };
}
