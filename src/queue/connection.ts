import { Queue, ConnectionOptions } from 'bullmq';
import { config } from '../config';

export const INGEST_QUEUE = 'ingest';

/** Shared Redis connection config for BullMQ components */
export function getRedisConnectionOpts(): ConnectionOptions {
  return {
    host: config.redisHost,
    port: config.redisPort,
    password: config.redisPassword || undefined,
    maxRetriesPerRequest: null, // Required by BullMQ
  };
}

let _ingestQueue: Queue | null = null;

/** Get (or create) the shared ingest queue instance */
export function getIngestQueue(): Queue {
  if (!_ingestQueue) {
    _ingestQueue = new Queue(INGEST_QUEUE, {
      connection: getRedisConnectionOpts(),
    });
  }
  return _ingestQueue;
}
