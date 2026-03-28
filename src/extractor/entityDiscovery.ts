import Anthropic from '@anthropic-ai/sdk';
import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';
import { config } from '../config';
import { Chunk } from '../chunker/types';
import { stripSurrogates } from '../utils/sanitizeText';

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey });

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const ChatEntityConfigSchema = z.object({
  chatId: z.string(),
  domain: z.string(),
  projectNames: z.array(z.string()),
  companyNames: z.array(z.string()),
  personNames: z.array(z.string()),
  locations: z.array(z.string()),
  topics: z.array(z.string()),
  monetaryUnitLiterals: z.array(z.string()),
  discoveredAt: z.string(),
});

export type ChatEntityConfig = z.infer<typeof ChatEntityConfigSchema>;

// ---------------------------------------------------------------------------
// Tool definition for Claude entity extraction
// ---------------------------------------------------------------------------

const ENTITY_DISCOVERY_TOOL: Anthropic.Tool = {
  name: 'extract_chat_entities',
  description: 'Extract named entities and domain context from WhatsApp chat messages',
  input_schema: {
    type: 'object' as const,
    properties: {
      domain: {
        type: 'string',
        description:
          'One-word domain: construction, software, real_estate, finance, logistics, healthcare, retail, other',
      },
      projectNames: {
        type: 'array',
        items: { type: 'string' },
        description: 'Project names and their common abbreviations',
      },
      companyNames: {
        type: 'array',
        items: { type: 'string' },
        description: 'Company and organization names',
      },
      personNames: {
        type: 'array',
        items: { type: 'string' },
        description: 'Person names (first names or full names found in chat)',
      },
      locations: {
        type: 'array',
        items: { type: 'string' },
        description: 'Location names (cities, regions, sites)',
      },
      topics: {
        type: 'array',
        items: { type: 'string' },
        description: '3-8 recurring themes or topic keywords in this chat',
      },
      monetaryUnitLiterals: {
        type: 'array',
        items: { type: 'string' },
        description: 'Monetary unit abbreviations used in the chat, e.g. "Cr", "USD", "EUR", "K"',
      },
    },
    required: ['domain', 'projectNames', 'companyNames', 'personNames', 'topics'],
  },
};

// ---------------------------------------------------------------------------
// In-process cache (5-minute TTL) — avoids per-query disk reads
// ---------------------------------------------------------------------------

const entityConfigCache = new Map<string, { data: ChatEntityConfig; loadedAt: number }>();
const ENTITY_CACHE_TTL_MS = 5 * 60 * 1000;

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

function configPath(chatId: string): string {
  return path.join(config.entityDictionaryDir, `${chatId}.json`);
}

function saveEntityConfig(cfg: ChatEntityConfig): void {
  const dir = config.entityDictionaryDir;
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  // Atomic write: write to .tmp then rename
  const target = configPath(cfg.chatId);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

export function getEntityConfig(chatId: string): ChatEntityConfig | null {
  const cached = entityConfigCache.get(chatId);
  if (cached && Date.now() - cached.loadedAt < ENTITY_CACHE_TTL_MS) {
    return cached.data;
  }

  const filePath = configPath(chatId);
  if (!fs.existsSync(filePath)) return null;

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const parsed = ChatEntityConfigSchema.safeParse(raw);
    if (!parsed.success) return null;
    entityConfigCache.set(chatId, { data: parsed.data, loadedAt: Date.now() });
    return parsed.data;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sample selection — stratified across first/middle/last thirds of the chat
// ---------------------------------------------------------------------------

function sampleChunks(chunks: Chunk[], maxSamples = 25): Chunk[] {
  if (chunks.length <= maxSamples) return chunks;

  const third = Math.floor(chunks.length / 3);
  const samplesPerSection = Math.floor(maxSamples / 3);
  const result: Chunk[] = [];

  // First third
  const step1 = Math.max(1, Math.floor(third / samplesPerSection));
  for (let i = 0; i < third && result.length < samplesPerSection; i += step1) {
    result.push(chunks[i]);
  }

  // Middle third
  const step2 = Math.max(1, Math.floor(third / samplesPerSection));
  for (let i = third; i < 2 * third && result.length < 2 * samplesPerSection; i += step2) {
    result.push(chunks[i]);
  }

  // Last third
  const step3 = Math.max(1, Math.floor(third / samplesPerSection));
  for (let i = 2 * third; i < chunks.length && result.length < maxSamples; i += step3) {
    result.push(chunks[i]);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Main discovery function
// ---------------------------------------------------------------------------

/**
 * Auto-discovers entities from a sample of the chat using Claude Haiku.
 * Optionally merges user-provided context (user context takes precedence on conflicts).
 * Falls back gracefully to an empty config if the LLM call fails.
 */
export async function discoverEntities(
  chunks: Chunk[],
  chatId: string,
  userProvidedContext?: Partial<ChatEntityConfig>
): Promise<ChatEntityConfig> {
  // Try to load existing config first
  const existing = getEntityConfig(chatId);
  if (existing && !userProvidedContext) {
    console.log(`[EntityDiscovery] Using cached config for chatId ${chatId}`);
    return existing;
  }

  const samples = sampleChunks(chunks, 25);
  const sampleText = stripSurrogates(
    samples.map((c) => c.text.slice(0, 400)).join('\n---\n')
  );

  try {
    console.log(
      `[EntityDiscovery] Discovering entities for chatId ${chatId} (${samples.length} sample chunks)...`
    );

    const response = await anthropic.messages.create({
      model: config.discoveryModel,
      max_tokens: 1024,
      temperature: 0.2,
      tools: [ENTITY_DISCOVERY_TOOL],
      tool_choice: { type: 'tool', name: 'extract_chat_entities' },
      messages: [
        {
          role: 'user',
          content: `Extract entities from these WhatsApp chat samples:\n\n${sampleText}`,
        },
      ],
    });

    const toolUse = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
    );

    if (!toolUse) {
      throw new Error('No tool_use block in entity discovery response');
    }

    const discovered = toolUse.input as {
      domain: string;
      projectNames: string[];
      companyNames: string[];
      personNames: string[];
      locations?: string[];
      topics: string[];
      monetaryUnitLiterals?: string[];
    };

    // Merge with user-provided context (user takes precedence)
    const merged: ChatEntityConfig = {
      chatId,
      domain: userProvidedContext?.domain ?? discovered.domain ?? 'other',
      projectNames: dedupe([
        ...(userProvidedContext?.projectNames ?? []),
        ...(discovered.projectNames ?? []),
      ]),
      companyNames: dedupe([
        ...(userProvidedContext?.companyNames ?? []),
        ...(discovered.companyNames ?? []),
      ]),
      personNames: dedupe([
        ...(userProvidedContext?.personNames ?? []),
        ...(discovered.personNames ?? []),
      ]),
      locations: dedupe([
        ...(userProvidedContext?.locations ?? []),
        ...(discovered.locations ?? []),
      ]),
      topics: dedupe([
        ...(userProvidedContext?.topics ?? []),
        ...(discovered.topics ?? []),
      ]),
      monetaryUnitLiterals: dedupe([
        ...(userProvidedContext?.monetaryUnitLiterals ?? []),
        ...(discovered.monetaryUnitLiterals ?? []),
      ]),
      discoveredAt: new Date().toISOString(),
    };

    saveEntityConfig(merged);
    entityConfigCache.set(chatId, { data: merged, loadedAt: Date.now() });

    console.log(
      `[EntityDiscovery] Found: domain=${merged.domain}, ` +
        `${merged.projectNames.length} projects, ` +
        `${merged.companyNames.length} companies, ` +
        `${merged.personNames.length} people`
    );

    return merged;
  } catch (err) {
    console.error('[EntityDiscovery] LLM call failed — using empty config:', err);

    // Graceful fallback: ingest continues with empty entity config
    const empty: ChatEntityConfig = {
      chatId,
      domain: userProvidedContext?.domain ?? 'other',
      projectNames: userProvidedContext?.projectNames ?? [],
      companyNames: userProvidedContext?.companyNames ?? [],
      personNames: userProvidedContext?.personNames ?? [],
      locations: userProvidedContext?.locations ?? [],
      topics: userProvidedContext?.topics ?? [],
      monetaryUnitLiterals: userProvidedContext?.monetaryUnitLiterals ?? [],
      discoveredAt: new Date().toISOString(),
    };

    return empty;
  }
}

function dedupe(arr: string[]): string[] {
  return [...new Set(arr.filter((s) => s.trim().length > 0))];
}
