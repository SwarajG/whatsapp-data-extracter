import { QueueEvents } from 'bullmq';
import { getRedisConnectionOpts, getIngestQueue, INGEST_QUEUE } from './connection';
import { mapBullJobToIngestJob } from './jobMapper';
import { broadcastJobUpdate } from '../ws';

let queueEvents: QueueEvents | null = null;

/**
 * Starts listening for BullMQ job events and bridges them to WebSocket broadcasts.
 * Call this once after initWebSocket().
 */
export function startEventBridge(): void {
  queueEvents = new QueueEvents(INGEST_QUEUE, {
    connection: getRedisConnectionOpts(),
  });

  const queue = getIngestQueue();

  queueEvents.on('progress', async ({ jobId }) => {
    const job = await queue.getJob(jobId);
    if (job) broadcastJobUpdate(mapBullJobToIngestJob(job));
  });

  queueEvents.on('completed', async ({ jobId }) => {
    const job = await queue.getJob(jobId);
    if (job) broadcastJobUpdate(mapBullJobToIngestJob(job));
  });

  queueEvents.on('failed', async ({ jobId }) => {
    const job = await queue.getJob(jobId);
    if (job) broadcastJobUpdate(mapBullJobToIngestJob(job));
  });

  console.log('[EventBridge] Listening for ingest queue events');
}

/** Graceful shutdown */
export async function stopEventBridge(): Promise<void> {
  if (queueEvents) {
    await queueEvents.close();
    queueEvents = null;
  }
}
