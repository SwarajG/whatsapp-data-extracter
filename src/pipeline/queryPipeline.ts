import { parseQuery } from '../retriever/queryParser';
import { hybridSearch } from '../retriever/hybridRetriever';
import { assembleContext } from '../generator/contextAssembler';
import { SYSTEM_PROMPT_BASE, buildSystemPrompt, buildUserPrompt } from '../generator/promptBuilder';
import { generateAnswer } from '../generator/claudeClient';
import { QueryResult, fallbackResponse } from '../generator/types';
import { PAYLOAD_FIELDS } from '../indexer/schema';
import { getEntityConfig } from '../extractor/entityDiscovery';
import { initExtractor } from '../extractor/entityExtractor';
import { initTopicTagger } from '../extractor/topicTagger';
import {
  shouldEnrichWithWebSearch,
  composeWebSearchQueries,
  fetchWebContext,
} from '../generator/webSearchEnricher';
import { config } from '../config';

export interface QueryOptions {
  chatId?: string;
  topK?: number;
  filterProject?: string;
  filterSender?: string;
  dateFrom?: Date;
  dateTo?: Date;
}

/**
 * Full query pipeline:
 * parseQuery → hybridSearch (chatId-scoped) → assembleContext → buildPrompts → generateAnswer
 */
export async function runQuery(
  queryText: string,
  options: QueryOptions = {}
): Promise<QueryResult> {
  const startTime = Date.now();
  const chatId = options.chatId ?? 'default';
  console.log(`\n[Query] "${queryText}" (chatId: ${chatId})`);

  // 1. Load entity config for this chatId and init extractors
  const entityConfig = getEntityConfig(chatId);
  if (entityConfig) {
    initExtractor(entityConfig);
    initTopicTagger(entityConfig.topics);
  }

  // 2. Parse query intent and extract entities
  const searchQuery = parseQuery(queryText, options.topK);

  // Apply explicit overrides
  if (options.filterProject && !searchQuery.detectedProjects.includes(options.filterProject)) {
    searchQuery.detectedProjects.push(options.filterProject);
  }
  if (options.filterSender) searchQuery.filterSender = options.filterSender;
  if (options.dateFrom) searchQuery.dateFrom = options.dateFrom;
  if (options.dateTo) searchQuery.dateTo = options.dateTo;

  console.log('[Query] Detected projects:', searchQuery.detectedProjects);
  console.log('[Query] Detected companies:', searchQuery.detectedCompanies);
  console.log('[Query] Detected topics:', searchQuery.detectedTopics);

  // 3. Hybrid search (chatId-scoped)
  const retrieved = await hybridSearch(searchQuery, chatId);
  console.log(`[Query] Retrieved ${retrieved.length} chunks`);

  if (retrieved.length === 0) {
    console.warn('[Query] No chunks retrieved — check that data has been ingested.');
    return fallbackResponse(
      queryText,
      chatId,
      'No relevant chat data found. Please ensure the chat has been ingested first.',
      []
    );
  }

  // 4. Pre-generation web search (for MARKET intent queries)
  let webContext;
  if (config.enableWebSearch && shouldEnrichWithWebSearch(queryText)) {
    console.log('[Query] Market query detected — fetching web context...');
    const searchQueries = await composeWebSearchQueries(queryText, entityConfig);
    webContext = await fetchWebContext(searchQueries);
    if (webContext.length > 0) {
      console.log(`[Query] Web context fetched from ${webContext.length} search(es)`);
    }
  }

  // 5. Assemble context
  const assembledContext = assembleContext(retrieved);

  // 6. Build prompts with entity config injected
  const systemPrompt = buildSystemPrompt(SYSTEM_PROMPT_BASE, entityConfig, null);
  const userPrompt = buildUserPrompt(queryText, assembledContext, webContext);

  // 7. Generate answer
  console.log('[Query] Calling Claude...');
  const sourceChunkIds = retrieved.map(
    (r) => (r.payload[PAYLOAD_FIELDS.chunkId] as string) ?? r.chunkId
  );
  const answer = await generateAnswer(queryText, chatId, systemPrompt, userPrompt, sourceChunkIds);

  console.log(
    `[Query] Done in ${Date.now() - startTime}ms (confidence: ${answer.response.confidence})`
  );

  return answer;
}
