import express from 'express';
import { createServer } from 'http';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { config } from './config';
import { router as healthRouter } from './routes/health';
import { router as ingestRouter } from './routes/ingest';
import { router as queryRouter } from './routes/query';
import { router as chatsRouter } from './routes/chats';
import { warmBM25Cache } from './retriever/bm25Index';
import { createCollection, getChunkCount, ensurePayloadIndexes } from './indexer/qdrantClient';
import { initWebSocket } from './ws';
import { startEventBridge } from './queue/eventBridge';

const app = express();

// Restrict CORS to the configured origin (not wildcard in production)
const allowedOrigin = process.env.CORS_ORIGIN ?? '*';
app.use(cors({ origin: allowedOrigin }));

// Rate limiting: protect against abuse
const queryLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });
const ingestLimiter = rateLimit({ windowMs: 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false });

app.use('/api/v1/query', queryLimiter);
// Only rate-limit POST /ingest (uploads), not GET /ingest/:jobId (polling)
app.post('/api/v1/ingest', ingestLimiter);

// Tighter body limit on query route (prevents oversized prompt injection)
app.use('/api/v1/query', express.json({ limit: '16kb' }));
app.use(express.json({ limit: '1mb' }));

// Mount routes
app.use('/api/v1', healthRouter);
app.use('/api/v1', ingestRouter);
app.use('/api/v1', queryRouter);
app.use('/api/v1', chatsRouter);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler — never leak internal error messages to clients
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

async function startup(): Promise<void> {
  console.log('Starting WhatsApp Chat RAG API...');

  // Ensure Qdrant collection + payload indexes exist
  try {
    await createCollection();
    await ensurePayloadIndexes();
  } catch (err) {
    console.error('Qdrant connection failed. Is Docker running?', err);
    console.error('Start Qdrant with: docker compose up -d qdrant');
    process.exit(1);
  }

  // Warm BM25 caches for all known chatIds
  const chunkCount = await getChunkCount();
  if (chunkCount > 0) {
    await warmBM25Cache();
  } else {
    console.log('No data indexed yet. Ingest a WhatsApp export to get started.');
  }

  const server = createServer(app);
  initWebSocket(server);
  startEventBridge();

  server.listen(config.port, () => {
    console.log(`\nServer running at http://localhost:${config.port}`);
    console.log(`  WS   ws://localhost:${config.port}/ws`);
    console.log(`  GET  http://localhost:${config.port}/api/v1/health`);
    console.log(`  GET  http://localhost:${config.port}/api/v1/chats`);
    console.log(`  POST http://localhost:${config.port}/api/v1/ingest  (field: "file")`);
    console.log(`  POST http://localhost:${config.port}/api/v1/query   (body: { query, chatId })`);
    console.log('');
  });
}

startup().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
