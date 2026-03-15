import { Router, Request, Response } from 'express';
import { healthCheck, getChunkCount } from '../indexer/qdrantClient';
import { getBM25IndexSize } from '../retriever/bm25Index';

export const router = Router();

router.get('/health', async (_req: Request, res: Response) => {
  const qdrantOk = await healthCheck();
  const chunksIndexed = qdrantOk ? await getChunkCount() : 0;
  const bm25Size = getBM25IndexSize('default');

  res.json({
    status: 'ok',
    qdrant: qdrantOk ? 'connected' : 'disconnected',
    chunksIndexed,
    bm25IndexSize: bm25Size,
    timestamp: new Date().toISOString(),
  });
});
