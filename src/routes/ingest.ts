import { Router, Request, Response } from 'express';
import multer from 'multer';
import * as path from 'path';
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { config } from '../config';
import { runIngest } from '../pipeline/ingestPipeline';
import { chatIdFromSourceFile } from '../indexer/qdrantClient';
import type { IngestJob, IngestPhase } from '../pipeline/types';

export const router = Router();

// In-memory job store (sufficient for single-process use; Stage 4 can use Redis)
const jobs = new Map<string, IngestJob>();

// Clean up jobs older than 1 hour to prevent unbounded memory growth
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of jobs) {
    if (job.createdAt < cutoff) jobs.delete(id);
  }
}, 10 * 60 * 1000);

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
    if (!file.originalname.endsWith('.txt')) {
      return cb(new Error('Only .txt WhatsApp export files are accepted'));
    }
    cb(null, true);
  },
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max
});

/**
 * POST /ingest
 * Accepts a WhatsApp .txt file and optional JSON context.
 * Returns immediately with { jobId, chatId } — use GET /ingest/:jobId to poll.
 */
router.post('/ingest', upload.single('file'), (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
    return;
  }

  const jobId = randomUUID();
  const chatId = chatIdFromSourceFile(req.file.originalname);
  const filePath = req.file.path;
  const originalName = req.file.originalname;

  const job: IngestJob = {
    jobId,
    chatId,
    sourceFile: originalName,
    status: 'PENDING',
    progress: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  jobs.set(jobId, job);

  // Return immediately — process asynchronously after response flush
  res.status(202).json({ jobId, chatId });

  setImmediate(() => {
    const updateJob = (phase: IngestPhase, progress: number) => {
      const j = jobs.get(jobId);
      if (j) { j.status = phase; j.progress = progress; j.updatedAt = Date.now(); }
    };

    runIngest(filePath, originalName, (phase, progress) => {
      updateJob(phase as IngestPhase, progress);
    })
      .then((result) => {
        const j = jobs.get(jobId);
        if (j) { j.status = 'COMPLETE'; j.progress = 100; j.result = result; j.updatedAt = Date.now(); }
      })
      .catch((err: unknown) => {
        console.error('[Ingest job] Error:', err);
        const j = jobs.get(jobId);
        if (j) {
          j.status = 'FAILED';
          j.error = err instanceof Error ? err.message : 'Ingest failed';
          j.updatedAt = Date.now();
        }
      });
  });
});

/**
 * GET /ingest/:jobId
 * Returns the current status of an ingest job.
 */
router.get('/ingest/:jobId', (req: Request<{ jobId: string }>, res: Response) => {
  const job = jobs.get(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: 'Job not found' });
    return;
  }
  res.json(job);
});
