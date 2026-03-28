// Crash handlers — must be first to catch OOM / native crashes
process.on('uncaughtException', (err) => {
  console.error('[Worker] FATAL uncaughtException:', err);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Worker] FATAL unhandledRejection:', reason);
  process.exit(1);
});

import { Worker, Job } from 'bullmq';
import * as path from 'path';
import { getRedisConnectionOpts, INGEST_QUEUE } from './queue/connection';
import { runIngest } from './pipeline/ingestPipeline';
import { extractZip, cleanupTempDir } from './parser/zipExtractor';
import { chatIdFromSourceFile } from './indexer/qdrantClient';
import type { IngestPhase, IngestFormat, MediaProgress } from './pipeline/types';

interface IngestJobData {
  filePath: string;
  originalName: string;
  isZip: boolean;
  chatId: string;
}

const worker = new Worker<IngestJobData>(
  INGEST_QUEUE,
  async (job: Job<IngestJobData>) => {
    const { filePath, originalName, isZip } = job.data;
    let tempDir: string | null = null;

    const updateProgress = async (phase: IngestPhase, progress: number, mediaProgress?: MediaProgress) => {
      await job.updateProgress({ phase, progress, mediaProgress });
    };

    try {
      if (isZip) {
        await updateProgress('EXTRACTING_ZIP', 5);
        const extraction = await extractZip(filePath);
        tempDir = extraction.tempDir;

        const innerTxtName = path.basename(extraction.chatFilePath);
        const realChatId = chatIdFromSourceFile(innerTxtName);

        // Update chatId in job data so mapper can read it
        await job.updateData({ ...job.data, chatId: realChatId });

        const result = await runIngest(
          extraction.chatFilePath,
          innerTxtName,
          (phase, progress, mediaProgress) => updateProgress(phase as IngestPhase, progress, mediaProgress),
          { format: 'zip' as IngestFormat, mediaFiles: extraction.mediaFiles },
        );

        return result;
      } else {
        const result = await runIngest(filePath, originalName, (phase, progress) => {
          updateProgress(phase as IngestPhase, progress);
        });
        return result;
      }
    } finally {
      if (tempDir) cleanupTempDir(tempDir);
    }
  },
  {
    connection: getRedisConnectionOpts(),
    concurrency: 1, // One ingest at a time to respect API rate limits
  },
);

worker.on('completed', (job) => {
  console.log(`[Worker] Job ${job.id} completed`);
});

worker.on('failed', (job, err) => {
  console.error(`[Worker] Job ${job?.id} failed:`, err.message);
});

worker.on('error', (err) => {
  console.error('[Worker] Worker error:', err);
});

// Graceful shutdown
async function shutdown() {
  console.log('[Worker] Shutting down...');
  await worker.close();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log('[Worker] Started, waiting for ingest jobs...');
