// Module-level topic keywords — re-initialized by initTopicTagger
let TOPIC_KEYWORDS: Record<string, string[]> = {};

/**
 * Initializes topic keywords from per-chat entity config topics.
 * Each topic becomes a keyword category with the topic itself as the sole keyword.
 * Call once at ingest/query time for a specific chatId.
 */
export function initTopicTagger(topics: string[]): void {
  TOPIC_KEYWORDS = {};
  for (const topic of topics) {
    if (topic.trim()) {
      TOPIC_KEYWORDS[topic] = [topic.toLowerCase()];
    }
  }
}

/**
 * Tags a text with topics based on keyword matching.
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
