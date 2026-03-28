import { Chunk } from './types';
import type { ChatEntityConfig } from '../extractor/entityDiscovery';

/**
 * Assigns topicThread to each chunk using entity-density + Jaccard similarity.
 *
 * Algorithm:
 * 1. For each chunk, build an entity set (all project + company names found in text)
 * 2. The dominant entity is the first projectName found, falling back to first companyName
 * 3. Assign that as topicThread (a single string, not an array — for Qdrant MatchValue)
 * 4. Chunks with no detected entities get topicThread: null
 *
 * This runs synchronously at ingest time with no external dependencies.
 */
export function assignTopicThreads(
  chunks: Chunk[],
  entityConfig: ChatEntityConfig
): Chunk[] {
  const allEntities = [
    ...entityConfig.projectNames,
    ...entityConfig.companyNames,
  ].map((name) => ({
    name,
    isProject: entityConfig.projectNames.includes(name),
    pattern: new RegExp(`\\b${escapeRegex(name)}\\b`, 'i'),
  }));

  // Sentinel phrases that indicate a topic shift
  const TOPIC_SHIFT_PATTERNS = [
    /\bregarding\s+\w/i,
    /\bnew\s+topic\b/i,
    /@all\b/i,
    /\bFYI\s+all\b/i,
  ];

  for (const chunk of chunks) {
    const text = chunk.text;
    const foundEntities: Array<{ name: string; isProject: boolean; position: number }> = [];

    for (const entity of allEntities) {
      const match = entity.pattern.exec(text);
      if (match) {
        foundEntities.push({
          name: entity.name,
          isProject: entity.isProject,
          position: match.index,
        });
      }
    }

    // Check for topic-shift sentinel phrases
    const hasSentinel = TOPIC_SHIFT_PATTERNS.some((p) => p.test(text));

    if (foundEntities.length === 0 || hasSentinel) {
      chunk.metadata.topicThread = null;
      continue;
    }

    // Sort by position to pick the first mentioned entity
    foundEntities.sort((a, b) => a.position - b.position);

    // Prefer project names over company names
    const firstProject = foundEntities.find((e) => e.isProject);
    chunk.metadata.topicThread = (firstProject ?? foundEntities[0]).name;
  }

  return chunks;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
