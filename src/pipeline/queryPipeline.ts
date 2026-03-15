import { parseQuery } from '../retriever/queryParser';
import { hybridSearch } from '../retriever/hybridRetriever';
import { assembleContext } from '../generator/contextAssembler';
import { SYSTEM_PROMPT, buildUserPrompt } from '../generator/promptBuilder';
import { generateAnswer } from '../generator/claudeClient';
import { AnswerResponse } from '../generator/types';
import { PAYLOAD_FIELDS } from '../indexer/schema';

export interface QueryOptions {
  topK?: number;
  filterProject?: string;
  filterSender?: string;
  dateFrom?: Date;
  dateTo?: Date;
}

/**
 * Full query pipeline:
 * parseQuery → hybridSearch → assembleContext → buildPrompts → generateAnswer
 */
export async function runQuery(
  queryText: string,
  options: QueryOptions = {}
): Promise<AnswerResponse> {
  const startTime = Date.now();
  console.log(`\n[Query] "${queryText}"`);

  // 1. Parse query intent and extract entities
  const searchQuery = parseQuery(queryText, options.topK);

  // Override filters if explicitly provided
  if (options.filterProject && !searchQuery.detectedProjects.includes(options.filterProject)) {
    searchQuery.detectedProjects.push(options.filterProject);
  }
  if (options.dateFrom) searchQuery.dateFrom = options.dateFrom;
  if (options.dateTo) searchQuery.dateTo = options.dateTo;

  console.log('[Query] Detected projects:', searchQuery.detectedProjects);
  console.log('[Query] Detected companies:', searchQuery.detectedCompanies);
  console.log('[Query] Detected topics:', searchQuery.detectedTopics);

  // 2. Hybrid search
  const retrieved = await hybridSearch(searchQuery);
  console.log(`[Query] Retrieved ${retrieved.length} chunks`);

  if (retrieved.length === 0) {
    console.warn('[Query] No chunks retrieved — check that data has been ingested.');
    return {
      query: queryText,
      summary: 'No relevant chat data found. Please ensure the chat has been ingested first.',
      tenders: [],
      timeline: [],
      patterns: [],
      gaps: ['No indexed data found matching this query.'],
      sourceChunks: [],
      confidence: 'LOW',
      lowConfidenceClaims: [],
    };
  }

  // 3. Assemble context
  const assembledContext = assembleContext(retrieved);

  // 4. Build prompts
  const userPrompt = buildUserPrompt(queryText, assembledContext);

  // 5. Generate answer
  console.log('[Query] Calling Claude...');
  const sourceChunkIds = retrieved.map(
    (r) => r.payload[PAYLOAD_FIELDS.chunkId] as string ?? r.chunkId
  );
  const answer = await generateAnswer(queryText, SYSTEM_PROMPT, userPrompt, sourceChunkIds);

  console.log(
    `[Query] Done in ${Date.now() - startTime}ms (confidence: ${answer.confidence})`
  );

  return answer;
}
