import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { LLMResponseSchema, QueryResult, fallbackResponse } from './types';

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
      system: systemPrompt,
      tools: [RESPOND_TOOL],
      tool_choice: { type: 'tool', name: 'respond_to_query' },
      messages: [{ role: 'user', content: userPrompt }],
    });

    // Extract the tool_use block — guaranteed to exist due to tool_choice: forced
    const toolUse = message.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
    );

    if (!toolUse) {
      console.error('[Claude] No tool_use block in response');
      return fallbackResponse(query, chatId, 'No tool_use block in Claude response', sourceChunkIds);
    }

    const result = LLMResponseSchema.safeParse(toolUse.input);

    if (!result.success) {
      console.error('[Claude] Schema validation errors:', result.error.issues);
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
