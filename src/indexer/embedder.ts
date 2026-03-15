import OpenAI from 'openai';
import { config } from '../config';

const openai = new OpenAI({ apiKey: config.openaiApiKey });

const MAX_CHARS = 6000;   // safe approximation below the 8191 token limit
const BATCH_SIZE = 100;
const MAX_RETRIES = 3;

/**
 * Generates embeddings for an array of texts using OpenAI text-embedding-3-small.
 * Batches requests and retries on rate limit errors.
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const allEmbeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE).map(truncate);
    const embeddings = await embedBatchWithRetry(batch);
    allEmbeddings.push(...embeddings);
  }

  return allEmbeddings;
}

/**
 * Generates embedding for a single query string.
 */
export async function embedQuery(text: string): Promise<number[]> {
  const embeddings = await embedBatchWithRetry([truncate(text)]);
  return embeddings[0];
}

async function embedBatchWithRetry(texts: string[]): Promise<number[][]> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const response = await openai.embeddings.create({
        model: config.embeddingModel,
        input: texts,
        dimensions: config.embeddingDimensions,
      });

      // Sort by index to guarantee order matches input
      const sorted = response.data.sort((a, b) => a.index - b.index);
      return sorted.map((d) => d.embedding);
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const status = (err as { status?: number }).status;
      if (status === 429) {
        const delay = Math.pow(2, attempt) * 1000;
        console.warn(`OpenAI rate limit hit, retrying in ${delay}ms...`);
        await sleep(delay);
      } else {
        throw lastError;
      }
    }
  }

  throw lastError ?? new Error('Embedding failed after retries');
}

function truncate(text: string): string {
  if (text.length <= MAX_CHARS) return text;
  console.warn(`Truncating chunk text from ${text.length} to ${MAX_CHARS} chars`);
  return text.slice(0, MAX_CHARS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
