import { z } from 'zod';

// ---------------------------------------------------------------------------
// LLM output schema — what Claude actually returns via tool_use
// ---------------------------------------------------------------------------

export const LLMResponseSchema = z.object({
  summary: z.string().max(2000),
  intent: z.enum(['PROJECT_STATE', 'BLOCKERS', 'TIMELINE', 'OWNERSHIP', 'MARKET', 'GENERAL']),
  current_state: z.object({
    phase: z.string().nullable(),
    last_updated: z.string().nullable(),
    key_facts: z.array(z.string().max(500)),
  }),
  timeline: z
    .array(
      z.object({
        date: z.string(),
        event: z.string().max(500),
        sender: z.string().nullable().optional(),
      })
    )
    .max(100),
  open_issues: z
    .array(
      z.object({
        issue: z.string().max(500),
        raised_by: z.string().nullable(),
        raised_on: z.string().nullable(),
        status: z.enum(['Open', 'Resolved', 'Escalated']),
        is_blocker: z.boolean().optional(),
        owner: z.string().nullable().optional(),
      })
    )
    .max(50),
  ownership: z
    .array(
      z.object({
        person: z.string(),
        responsibility: z.string().max(300),
      })
    )
    .max(30),
  market_context: z.object({
    sourced_from: z.enum(['web_search', 'chat_only']),
    points: z.array(z.string().max(500)),
  }),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  confidence_reason: z.string().optional(),
  gaps: z.array(z.string().max(500)).max(20),
  low_confidence_claims: z.array(z.string().max(500)).max(20),
});

export type LLMResponse = z.infer<typeof LLMResponseSchema>;

// ---------------------------------------------------------------------------
// Full pipeline result — assembled by queryPipeline.ts, NOT by Claude
// ---------------------------------------------------------------------------

export interface QueryResult {
  query: string;
  chatId: string;
  response: LLMResponse;
  sourceChunks: string[];
  retrievedAt: Date;
}

// Backwards-compat alias for routes
export type AnswerResponse = QueryResult;

// ---------------------------------------------------------------------------
// Fallback when LLM output cannot be parsed
// ---------------------------------------------------------------------------

export function fallbackResponse(
  query: string,
  chatId: string,
  rawText: string,
  sourceChunks: string[]
): QueryResult {
  return {
    query,
    chatId,
    response: {
      summary: rawText.slice(0, 2000),
      intent: 'GENERAL',
      current_state: { phase: null, last_updated: null, key_facts: [] },
      timeline: [],
      open_issues: [],
      ownership: [],
      market_context: { sourced_from: 'chat_only', points: [] },
      confidence: 'LOW',
      confidence_reason: 'Response could not be parsed from LLM output.',
      gaps: ['Could not parse structured response from LLM.'],
      low_confidence_claims: ['Full response could not be parsed.'],
    },
    sourceChunks,
    retrievedAt: new Date(),
  };
}
