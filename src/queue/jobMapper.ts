import type { Job } from 'bullmq';
import type { IngestJob, IngestPhase, MediaProgress } from '../pipeline/types';

/**
 * Maps a BullMQ Job to our existing IngestJob interface
 * so the frontend sees the exact same JSON shape.
 */
export function mapBullJobToIngestJob(job: Job): IngestJob {
  const progress = (job.progress as {
    phase?: IngestPhase;
    progress?: number;
    mediaProgress?: MediaProgress;
  }) || {};

  let status: IngestPhase;
  if (job.finishedOn && job.returnvalue) {
    status = 'COMPLETE';
  } else if (job.failedReason) {
    status = 'FAILED';
  } else if (progress.phase) {
    status = progress.phase;
  } else if (job.processedOn) {
    status = 'PARSING';
  } else {
    status = 'PENDING';
  }

  const result: IngestJob = {
    jobId: job.id!,
    chatId: job.data.chatId ?? `pending-${job.id}`,
    sourceFile: job.data.originalName,
    status,
    progress: progress.progress ?? (status === 'COMPLETE' ? 100 : 0),
    createdAt: job.timestamp,
    updatedAt: job.finishedOn ?? job.processedOn ?? job.timestamp,
  };

  if (progress.mediaProgress) {
    result.mediaProgress = progress.mediaProgress;
  }

  if (job.returnvalue) {
    result.result = job.returnvalue;
  }

  if (job.failedReason) {
    result.error = job.failedReason;
  }

  return result;
}
