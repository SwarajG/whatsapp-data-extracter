import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { LLMResponseSchema, QueryResult, fallbackResponse } from './types';
import { stripSurrogates } from '../utils/sanitizeText';

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

/**
 * The tool definition that forces Claude to return structured JSON.
 * tool_choice: forced eliminates the class of failures where Claude
 * decides to explain instead of responding with structured output.
 */
const RESPOND_TOOL: Anthropic.Tool = {
  name: 'respond_to_query',
  description: 'Respond to the business intelligence query with structured analysis of the chat',
  input_schema: {
    type: 'object' as const,
    properties: {
      summary: { type: 'string', description: '2-4 sentence executive answer', maxLength: 2000 },
      intent: {
        type: 'string',
        enum: ['PROJECT_STATE', 'BLOCKERS', 'TIMELINE', 'OWNERSHIP', 'MARKET', 'GENERAL'],
        description: 'Self-classified query intent',
      },
      current_state: {
        type: 'object',
        properties: {
          phase: { type: ['string', 'null'], description: 'Current project phase' },
          last_updated: { type: ['string', 'null'], description: 'Date of most recent update (YYYY-MM-DD)' },
          key_facts: { type: 'array', items: { type: 'string' }, description: 'Key facts with attribution' },
        },
        required: ['phase', 'last_updated', 'key_facts'],
      },
      timeline: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            date: { type: 'string' },
            event: { type: 'string' },
            sender: { type: ['string', 'null'] },
          },
          required: ['date', 'event'],
        },
        maxItems: 100,
      },
      open_issues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            issue: { type: 'string' },
            raised_by: { type: ['string', 'null'] },
            raised_on: { type: ['string', 'null'] },
            status: { type: 'string', enum: ['Open', 'Resolved', 'Escalated'] },
            is_blocker: { type: 'boolean' },
            owner: { type: ['string', 'null'] },
          },
          required: ['issue', 'raised_by', 'raised_on', 'status'],
        },
        maxItems: 50,
      },
      ownership: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            person: { type: 'string' },
            responsibility: { type: 'string' },
          },
          required: ['person', 'responsibility'],
        },
        maxItems: 30,
      },
      market_context: {
        type: 'object',
        properties: {
          sourced_from: { type: 'string', enum: ['web_search', 'chat_only'] },
          points: { type: 'array', items: { type: 'string' } },
        },
        required: ['sourced_from', 'points'],
      },
      confidence: { type: 'string', enum: ['HIGH', 'MEDIUM', 'LOW'] },
      confidence_reason: { type: 'string', description: 'Why confidence is LOW or MEDIUM' },
      gaps: { type: 'array', items: { type: 'string' }, maxItems: 20 },
      low_confidence_claims: { type: 'array', items: { type: 'string' }, maxItems: 20 },
    },
    required: [
      'summary', 'intent', 'current_state', 'timeline', 'open_issues',
      'ownership', 'market_context', 'confidence', 'gaps', 'low_confidence_claims',
    ],
  },
};

/**
 * Strips XML-style <parameter name="..."> leakage that claude-sonnet-4-6 occasionally
 * injects into string fields of tool_use output. Also coerces current_state back to an
 * object if the model serialized it as a string.
 */
function sanitizeToolInput(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return input;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const obj = { ...(input as Record<string, unknown>) };

  // Strip leading <parameter name="..."> tag from any string value
  const paramTagRe = /^\s*<parameter name="[^"]*">\s*/;
  for (const key of Object.keys(obj)) {
    if (typeof obj[key] === 'string') {
      obj[key] = (obj[key] as string).replace(paramTagRe, '').trim();
    }
  }

  // Coerce current_state if it came back as a string (model placed phase value there)
  if (typeof obj['current_state'] === 'string') {
    const phaseText = (obj['current_state'] as string).replace(paramTagRe, '').trim();
    obj['current_state'] = {
      phase: phaseText || null,
      last_updated: typeof obj['last_updated'] === 'string' ? obj['last_updated'] : null,
      key_facts: Array.isArray(obj['key_facts']) ? obj['key_facts'] : [],
    };
    // Remove stray top-level fields that were meant to be inside current_state
    delete obj['last_updated'];
    delete obj['key_facts'];
  } else if (typeof obj['current_state'] === 'object' && obj['current_state'] !== null) {
    // Sanitize nested strings inside current_state too
    const cs = obj['current_state'] as Record<string, unknown>;
    for (const key of Object.keys(cs)) {
      if (typeof cs[key] === 'string') {
        cs[key] = (cs[key] as string).replace(paramTagRe, '').trim();
      }
    }
  }

  // Coerce market_context if it came back as a string
  if (typeof obj['market_context'] === 'string') {
    obj['market_context'] = { sourced_from: 'chat_only', points: [] };
  } else if (typeof obj['market_context'] === 'object' && obj['market_context'] !== null) {
    const mc = obj['market_context'] as Record<string, unknown>;
    for (const key of Object.keys(mc)) {
      if (typeof mc[key] === 'string') {
        mc[key] = (mc[key] as string).replace(paramTagRe, '').trim();
      }
    }
  }

  return obj;
}

/**
 * Sends a prompt to Claude using tool_use with tool_choice: forced.
 * This guarantees a structured response — Claude cannot decide to explain instead of respond.
 */
export async function generateAnswer(
  query: string,
  chatId: string,
  systemPrompt: string,
  userPrompt: string,
  sourceChunkIds: string[]
): Promise<QueryResult> {
  console.log('[Claude] Using model:', config.claudeModel);

  try {
    const message = await anthropic.messages.create({
      model: config.claudeModel,
      max_tokens: config.claudeMaxTokens,
      temperature: 0,
      system: stripSurrogates(systemPrompt),
      tools: [RESPOND_TOOL],
      tool_choice: { type: 'tool', name: 'respond_to_query' },
      messages: [{ role: 'user', content: stripSurrogates(userPrompt) }],
    });

    // Extract the tool_use block — guaranteed to exist due to tool_choice: forced
    const toolUse = message.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
    );

    if (!toolUse) {
      console.error('[Claude] No tool_use block in response');
      return fallbackResponse(query, chatId, 'No tool_use block in Claude response', sourceChunkIds);
    }

    const sanitized = sanitizeToolInput(toolUse.input);
    const result = LLMResponseSchema.safeParse(sanitized);

    if (!result.success) {
      console.error('[Claude] Schema validation errors:', result.error.issues);
      console.error('[Claude] Raw tool input:', JSON.stringify(toolUse.input).slice(0, 500));
      return fallbackResponse(query, chatId, JSON.stringify(toolUse.input), sourceChunkIds);
    }

    return {
      query,
      chatId,
      response: result.data,
      sourceChunks: sourceChunkIds,
      retrievedAt: new Date(),
    };
  } catch (err) {
    console.error('[Claude] API error:', err);
    return fallbackResponse(query, chatId, `Claude API error: ${String(err)}`, sourceChunkIds);
  }
}
