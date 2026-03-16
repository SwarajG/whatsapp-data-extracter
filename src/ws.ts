import { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import type { IngestJob } from './pipeline/types';

let wss: WebSocketServer | null = null;

// Map jobId → Set of subscribed WebSocket clients
const subscribers = new Map<string, Set<WebSocket>>();

export function initWebSocket(server: HttpServer): WebSocketServer {
  wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'subscribe' && typeof msg.jobId === 'string') {
          if (!subscribers.has(msg.jobId)) {
            subscribers.set(msg.jobId, new Set());
          }
          subscribers.get(msg.jobId)!.add(ws);
        }
      } catch {
        // Ignore malformed messages
      }
    });

    ws.on('close', () => {
      // Remove from all subscriptions
      for (const subs of subscribers.values()) {
        subs.delete(ws);
      }
    });
  });

  return wss;
}

/** Push a job update to all clients subscribed to this jobId */
export function broadcastJobUpdate(job: IngestJob): void {
  const subs = subscribers.get(job.jobId);
  if (!subs || subs.size === 0) return;

  const payload = JSON.stringify({ type: 'job_update', job });

  for (const ws of subs) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    } else {
      subs.delete(ws);
    }
  }

  // Clean up completed/failed job subscriptions
  if (job.status === 'COMPLETE' || job.status === 'FAILED') {
    subscribers.delete(job.jobId);
  }
}
