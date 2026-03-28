import { Router, Request, Response } from 'express';
import multer from 'multer';
import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { config } from '../config';
import { chatIdFromSourceFile } from '../indexer/qdrantClient';
import { getIngestQueue } from '../queue/connection';
import { mapBullJobToIngestJob } from '../queue/jobMapper';

export const router = Router();

// Save uploaded files to data/raw/
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(config.dataDir, 'raw');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    // Sanitize filename: keep only safe characters
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    const ts = Date.now();
    cb(null, `${ts}_${safeName}`);
  },
});

const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    const name = file.originalname.toLowerCase();
    if (!name.endsWith('.txt') && !name.endsWith('.zip')) {
      return cb(new Error('Only .txt or .zip WhatsApp export files are accepted'));
    }
    cb(null, true);
  },
  limits: { fileSize: config.maxUploadSizeMb * 1024 * 1024 },
});

/**
 * POST /ingest
 * Accepts a WhatsApp .txt or .zip file.
 * Enqueues an ingest job via BullMQ. Returns { jobId, chatId } — poll GET /ingest/:jobId.
 */
router.post('/ingest', upload.single('file'), async (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
    return;
  }

  const jobId = randomUUID();
  const filePath = req.file.path;
  const originalName = req.file.originalname;
  const isZip = originalName.toLowerCase().endsWith('.zip');
  const chatId = isZip ? `pending-${jobId}` : chatIdFromSourceFile(originalName);

  const queue = getIngestQueue();
  await queue.add(
    'ingest',
    { filePath, originalName, isZip, chatId },
    {
      jobId,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 3600 },
    },
  );

  res.status(202).json({ jobId, chatId });
});

/**
 * GET /ingest/:jobId
 * Returns the current status of an ingest job from the BullMQ queue.
 */
router.get('/ingest/:jobId', async (req: Request<{ jobId: string }>, res: Response) => {
  const queue = getIngestQueue();
  const job = await queue.getJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json(mapBullJobToIngestJob(job));
});
