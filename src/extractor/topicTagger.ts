import { TOPIC_KEYWORDS } from './dictionaries';

/**
 * Tags a text with domain-specific topics based on keyword matching.
 * Returns a deduplicated list of matched topic tags.
 */
export function tagTopics(text: string): string[] {
  const lower = text.toLowerCase();
  const tags = new Set<string>();

  for (const [topic, keywords] of Object.entries(TOPIC_KEYWORDS)) {
    for (const kw of keywords) {
      if (lower.includes(kw.toLowerCase())) {
        tags.add(topic);
        break;
      }
    }
  }

  return [...tags];
}

/**
 * Extracts bid winner info from BID_RESULT tagged text.
 * Pattern: "<company> declared L1" or "<company> is L1"
 * Returns array of { winner, value } tuples.
 */
export function extractBidResults(
  text: string
): Array<{ winner: string; value: string | null }> {
  const results: Array<{ winner: string; value: string | null }> = [];

  // Match: "CompanyName declared L1 at 2800 Cr" or "CompanyName is L1"
  const pattern =
    /(\b[\w\s-]+?)\s+(?:declared|is|was)\s+[Ll]1(?:\s+(?:in|at|for)\s+[\w\s]+)?(?:\s+at\s+([\d,.]+ ?(?:Cr|Crore|crore)))?/g;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const winner = match[1].trim();
    const value = match[2] ? match[2].trim() : null;
    // Filter out short/noise matches
    if (winner.length >= 2 && winner.length <= 40) {
      results.push({ winner, value });
    }
  }

  return results;
}
