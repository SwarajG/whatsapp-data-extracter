import { z } from 'zod';

export const TenderInfoSchema = z.object({
  projectName: z.string(),
  capacity: z.string().optional().nullable(),
  client: z.string().optional().nullable(),
  estimatedValue: z.string().optional().nullable(),
  status: z.string(),                 // "Active" | "Won" | "Lost" | "Declined" | "Unknown"
  winner: z.string().optional().nullable(),
  l1Value: z.string().optional().nullable(),
  keyNotes: z.array(z.string()),
  bidDeadline: z.string().optional().nullable(),
  pqCriteria: z.string().optional().nullable(),
});

export const TimelineEventSchema = z.object({
  date: z.string(),                   // "YYYY-MM-DD" or "approx. Month YYYY"
  event: z.string(),
  sender: z.string().optional().nullable(),
});

export const AnswerResponseSchema = z.object({
  query: z.string(),
  summary: z.string(),
  tenders: z.array(TenderInfoSchema),
  timeline: z.array(TimelineEventSchema),
  patterns: z.array(z.string()),
  gaps: z.array(z.string()),
  sourceChunks: z.array(z.string()),
  confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  lowConfidenceClaims: z.array(z.string()),
});

export type TenderInfo = z.infer<typeof TenderInfoSchema>;
export type TimelineEvent = z.infer<typeof TimelineEventSchema>;
export type AnswerResponse = z.infer<typeof AnswerResponseSchema>;

/**
 * Fallback response when LLM output cannot be parsed.
 */
export function fallbackResponse(
  query: string,
  rawText: string,
  sourceChunks: string[]
): AnswerResponse {
  return {
    query,
    summary: rawText.slice(0, 2000),
    tenders: [],
    timeline: [],
    patterns: [],
    gaps: ['Could not parse structured response from LLM.'],
    sourceChunks,
    confidence: 'LOW',
    lowConfidenceClaims: ['Full response could not be parsed as structured JSON.'],
  };
}
