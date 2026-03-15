import express from 'express';
import cors from 'cors';
import { config } from './config';
import { router as healthRouter } from './routes/health';
import { router as ingestRouter } from './routes/ingest';
import { router as queryRouter } from './routes/query';
import { buildBM25Index, loadIndexState } from './retriever/bm25Index';
import { createCollection, getChunkCount } from './indexer/qdrantClient';

const app = express();

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Mount routes
app.use('/api/v1', healthRouter);
app.use('/api/v1', ingestRouter);
app.use('/api/v1', queryRouter);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: err.message });
});

async function startup(): Promise<void> {
  console.log('Starting WhatsApp Chat RAG API...');

  // Ensure Qdrant collection exists
  try {
    await createCollection();
  } catch (err) {
    console.error('Qdrant connection failed. Is Docker running?', err);
    console.error('Start Qdrant with: docker compose up -d qdrant');
    process.exit(1);
  }

  // Load or build BM25 index
  const chunkCount = await getChunkCount();
  if (chunkCount > 0) {
    const loaded = loadIndexState();
    if (!loaded) {
      console.log('BM25 state not found — rebuilding from Qdrant...');
      await buildBM25Index();
    } else {
      console.log(`Loaded BM25 index state (${chunkCount} chunks in Qdrant).`);
      // Still need to rebuild the in-memory engine since we only persisted chunk IDs
      await buildBM25Index();
    }
  } else {
    console.log('No data indexed yet. Ingest a WhatsApp export to get started.');
  }

  app.listen(config.port, () => {
    console.log(`\nServer running at http://localhost:${config.port}`);
    console.log(`  GET  http://localhost:${config.port}/api/v1/health`);
    console.log(`  POST http://localhost:${config.port}/api/v1/ingest  (field: "file")`);
    console.log(`  POST http://localhost:${config.port}/api/v1/query   (body: { query })`);
    console.log('');
  });
}

startup().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});
