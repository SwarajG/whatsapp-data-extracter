import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config';
import { AnswerResponse, AnswerResponseSchema, fallbackResponse } from './types';

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

/**
 * Sends a prompt to Claude and returns a parsed AnswerResponse.
 * Uses temperature=0 for deterministic, fact-based extraction.
 */
export async function generateAnswer(
  query: string,
  systemPrompt: string,
  userPrompt: string,
  sourceChunkIds: string[]
): Promise<AnswerResponse> {
  let rawText = '';

  console.log('Initializing Anthropic client with model:', config);

  try {
    const message = await anthropic.messages.create({
      model: config.claudeModel,
      max_tokens: config.claudeMaxTokens,
      temperature: 0,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    });

    rawText = extractTextContent(message.content);
  } catch (err) {
    console.error('Claude API error:', err);
    return fallbackResponse(query, `Claude API error: ${String(err)}`, sourceChunkIds);
  }

  return parseStructuredResponse(query, rawText, sourceChunkIds);
}

function extractTextContent(
  content: Anthropic.Messages.ContentBlock[]
): string {
  return content
    .filter((block): block is Anthropic.Messages.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

/**
 * Extracts JSON from the LLM response and validates it against AnswerResponseSchema.
 * Handles cases where Claude wraps JSON in markdown code blocks.
 */
function parseStructuredResponse(
  query: string,
  rawText: string,
  sourceChunkIds: string[]
): AnswerResponse {
  // Strip markdown code fences if present
  let jsonText = rawText.trim();

  // Remove ```json ... ``` or ``` ... ``` wrappers
  const fenceMatch = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    jsonText = fenceMatch[1].trim();
  }

  // If still not starting with {, try to extract the first JSON object
  if (!jsonText.startsWith('{')) {
    const objMatch = jsonText.match(/\{[\s\S]*\}/);
    if (objMatch) {
      jsonText = objMatch[0];
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    console.error('JSON parse error:', err);
    console.error('Raw LLM output:', rawText.slice(0, 500));
    return fallbackResponse(query, rawText, sourceChunkIds);
  }

  // Validate against schema
  const result = AnswerResponseSchema.safeParse({
    ...(parsed as object),
    query,
    sourceChunks: sourceChunkIds,
  });

  if (!result.success) {
    console.error('Schema validation errors:', result.error.issues);
    // Try to return a partial response with what we could parse
    const partial = parsed as Partial<AnswerResponse>;
    return {
      query,
      summary: partial.summary ?? rawText.slice(0, 500),
      tenders: partial.tenders ?? [],
      timeline: partial.timeline ?? [],
      patterns: partial.patterns ?? [],
      gaps: partial.gaps ?? [],
      sourceChunks: sourceChunkIds,
      confidence: partial.confidence ?? 'LOW',
      lowConfidenceClaims: partial.lowConfidenceClaims ?? ['Response validation failed'],
    };
  }

  return result.data;
}
