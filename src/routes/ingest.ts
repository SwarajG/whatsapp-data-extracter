import { Router, Request, Response } from 'express';
import multer from 'multer';
import * as path from 'path';
import * as fs from 'fs';
import { config } from '../config';
import { runIngest } from '../pipeline/ingestPipeline';

export const router = Router();

// Save uploaded files to data/raw/
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const dir = path.join(config.dataDir, 'raw');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    // Preserve original filename with timestamp prefix to avoid collisions
    const ts = Date.now();
    cb(null, `${ts}_${file.originalname}`);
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

router.post('/ingest', upload.single('file'), async (req: Request, res: Response) => {
  if (!req.file) {
    res.status(400).json({ error: 'No file uploaded. Use field name "file".' });
    return;
  }

  try {
    const result = await runIngest(req.file.path, req.file.originalname);
    res.json({
      status: 'success',
      ...result,
    });
  } catch (err) {
    console.error('[Ingest route] Error:', err);
    res.status(500).json({
      error: 'Ingest failed',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
