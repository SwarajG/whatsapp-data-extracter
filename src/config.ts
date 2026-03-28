import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

function optionalEnv(key: string, defaultValue: string): string {
  return process.env[key] ?? defaultValue;
}

function optionalEnvInt(key: string, defaultValue: number): number {
  const val = process.env[key];
  if (!val) return defaultValue;
  const parsed = parseInt(val, 10);
  return isNaN(parsed) ? defaultValue : parsed;
}

function optionalEnvBool(key: string, defaultValue: boolean): boolean {
  const val = process.env[key];
  if (!val) return defaultValue;
  return val.toLowerCase() === 'true' || val === '1';
}

function optionalEnvFloat(key: string, defaultValue: number): number {
  const val = process.env[key];
  return val ? parseFloat(val) : defaultValue;
}

export const config = {
  // API Keys
  openaiApiKey: requireEnv('OPENAI_API_KEY'),
  anthropicApiKey: requireEnv('ANTHROPIC_API_KEY'),

  // Redis (BullMQ)
  redisHost: optionalEnv('REDIS_HOST', 'localhost'),
  redisPort: optionalEnvInt('REDIS_PORT', 6379),
  redisPassword: optionalEnv('REDIS_PASSWORD', ''),

  // Qdrant
  qdrantHost: optionalEnv('QDRANT_HOST', 'localhost'),
  qdrantPort: optionalEnvInt('QDRANT_PORT', 6333),
  qdrantCollection: optionalEnv('QDRANT_COLLECTION', 'whatsapp_chunks'),

  // Chunking
  chunkTimeWindowHours: optionalEnvInt('CHUNK_TIME_WINDOW_HOURS', 2),
  maxChunkMessages: optionalEnvInt('MAX_CHUNK_MESSAGES', 25),
  minChunkMessages: optionalEnvInt('MIN_CHUNK_MESSAGES', 3),
  chunkOverlapMessages: optionalEnvInt('CHUNK_OVERLAP_MESSAGES', 4),

  // Retrieval
  retrievalTopK: optionalEnvInt('RETRIEVAL_TOP_K', 15),
  hybridAlpha: optionalEnvFloat('HYBRID_ALPHA', 0.7),

  // LLM
  claudeModel: optionalEnv('CLAUDE_MODEL', 'claude-sonnet-4-5'),
  claudeMaxTokens: optionalEnvInt('CLAUDE_MAX_TOKENS', 4096),

  // Embeddings
  embeddingModel: optionalEnv('EMBEDDING_MODEL', 'text-embedding-3-small'),
  embeddingDimensions: optionalEnvInt('EMBEDDING_DIMENSIONS', 1536),

  // App
  port: optionalEnvInt('PORT', 3000),

  // Features
  enableWebSearch: optionalEnvBool('ENABLE_WEB_SEARCH', false),
  enableDigestChunks: optionalEnvBool('ENABLE_DIGEST_CHUNKS', false),

  // Discovery
  discoveryModel: optionalEnv('DISCOVERY_MODEL', 'claude-haiku-4-5-20251001'),

  // Media Parsing
  maxUploadSizeMb: optionalEnvInt('MAX_UPLOAD_SIZE_MB', 2048),
  maxUnzipSizeMb: optionalEnvInt('MAX_UNZIP_SIZE_MB', 4096),
  maxMediaFiles: optionalEnvInt('MAX_MEDIA_FILES', 1000),
  maxVisionCallsPerIngest: optionalEnvInt('MAX_VISION_CALLS_PER_INGEST', 20),
  mediaInlineThresholdWords: optionalEnvInt('MEDIA_INLINE_THRESHOLD_WORDS', 300),
  mediaConcurrencyText: optionalEnvInt('MEDIA_CONCURRENCY_TEXT', 5),
  mediaConcurrencyImage: optionalEnvInt('MEDIA_CONCURRENCY_IMAGE', 2),
  maxPdfSizeMb: optionalEnvInt('MAX_PDF_SIZE_MB', 20),
  maxPdfPages: optionalEnvInt('MAX_PDF_PAGES', 30),
  mediaParseTimeoutMs: optionalEnvInt('MEDIA_PARSE_TIMEOUT_MS', 30_000),

  // Paths
  dataDir: path.resolve(process.cwd(), 'data'),
  bm25IndexPath: path.resolve(process.cwd(), 'data', 'bm25Index', 'bm25.json'),
  entityDictionaryDir: path.resolve(process.cwd(), 'data', 'dictionaries'),
};
