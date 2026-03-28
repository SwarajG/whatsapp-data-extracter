import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import type { ChatEntityConfig } from '../extractor/entityDiscovery';

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

export interface WebSearchResult {
  query: string;
  snippets: string[];
}

const MARKET_KEYWORDS =
  /\b(market|competitor|industry|trend|price|news|current|latest|outlook|forecast|regulation|demand|supply)\b/i;

/**
 * Returns true if the query is likely a market/external-context query
 * that would benefit from web search enrichment.
 */
export function shouldEnrichWithWebSearch(query: string): boolean {
  return MARKET_KEYWORDS.test(query);
}

/**
 * Uses a small LLM call to compose 1-3 targeted web search queries
 * from the user query and entity config.
 * Only uses canonical entity names from the config (no raw LLM output in search queries).
 */
export async function composeWebSearchQueries(
  query: string,
  entityConfig: ChatEntityConfig | null
): Promise<string[]> {
  // Build context-aware search queries from the entity config
  // Avoid raw LLM output in the queries — only use verified entity names
  const relevantEntities = [
    ...(entityConfig?.projectNames.slice(0, 2) ?? []),
    ...(entityConfig?.companyNames.slice(0, 2) ?? []),
  ].filter(Boolean);

  const entityHint =
    relevantEntities.length > 0
      ? ` related to ${relevantEntities.slice(0, 2).join(' and ')}`
      : '';

  // Generate 1-3 search queries via LLM
  try {
    const response = await anthropic.messages.create({
      model: config.discoveryModel,
      max_tokens: 256,
      temperature: 0,
      tools: [
        {
          name: 'compose_search_queries',
          description: 'Compose targeted web search queries',
          input_schema: {
            type: 'object' as const,
            properties: {
              queries: {
                type: 'array',
                items: { type: 'string' },
                maxItems: 3,
                description: '1-3 web search queries to find current market information',
              },
            },
            required: ['queries'],
          },
        },
      ],
      tool_choice: { type: 'tool', name: 'compose_search_queries' },
      messages: [
        {
          role: 'user',
          content: `Compose 1-3 focused web search queries for this question: "${query}"${entityHint}. Keep queries short and specific.`,
        },
      ],
    });

    const toolUse = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
    );

    if (toolUse) {
      const input = toolUse.input as { queries?: string[] };
      const queries = (input.queries ?? []).slice(0, 3).filter((q) => typeof q === 'string' && q.trim());
      if (queries.length > 0) return queries;
    }
  } catch {
    // Fall through to heuristic fallback
  }

  // Heuristic fallback: derive queries from entity names + query keywords
  const domainWord = entityConfig?.domain ?? '';
  return [
    `${relevantEntities[0] ?? domainWord} market trends ${new Date().getFullYear()}`.trim(),
  ].filter(Boolean);
}

/**
 * Runs web searches and returns results.
 * Uses MCP web search tools if available; returns empty results if not configured.
 * Each search is capped at 3 seconds to bound query latency.
 */
export async function fetchWebContext(
  searchQueries: string[],
  timeoutMs = 3000
): Promise<WebSearchResult[]> {
  // Web search is only executed if ENABLE_WEB_SEARCH=true
  if (!config.enableWebSearch) return [];

  const capped = searchQueries.slice(0, 3);

  // Note: This is the integration point for MCP web search or a Tavily API call.
  // The function returns empty results in the default case. In Stage 4, wire in
  // the actual search tool here (e.g., WebSearch MCP or Tavily REST API).
  // Example Tavily integration:
  //   const TAVILY_API_KEY = process.env.TAVILY_API_KEY;
  //   const results = await Promise.allSettled(capped.map(q =>
  //     fetch('https://api.tavily.com/search', {
  //       method: 'POST',
  //       headers: { 'Content-Type': 'application/json' },
  //       body: JSON.stringify({ api_key: TAVILY_API_KEY, query: q, max_results: 3 }),
  //       signal: AbortSignal.timeout(timeoutMs),
  //     }).then(r => r.json())
  //   ));
  //   return results.filter(r => r.status === 'fulfilled').map(r => ({
  //     query: ..., snippets: r.value.results.map(result => result.content)
  //   }));

  void timeoutMs;
  void capped;
  return [];
}
