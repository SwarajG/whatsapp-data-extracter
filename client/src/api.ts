import { HealthStatus, IngestJobStarted, IngestJob, QueryResult } from './types';

const BASE = '/api/v1';

export async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch(`${BASE}/health`);
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
  return res.json() as Promise<HealthStatus>;
}

export async function startIngest(file: File): Promise<IngestJobStarted> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${BASE}/ingest`, { method: 'POST', body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message ?? data.error ?? 'Upload failed');
  return data as IngestJobStarted;
}

/** Build the WebSocket URL from the current page location */
function getWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // In dev, Vite proxies /ws to the backend
  return `${proto}//${window.location.host}/ws`;
}

/** Uploads a file and listens for progress via WebSocket. Falls back to polling if WS fails. */
export async function uploadFile(
  file: File,
  onProgress?: (job: IngestJob) => void
): Promise<IngestJob> {
  const { jobId } = await startIngest(file);

  return new Promise((resolve, reject) => {
    let settled = false;

    const ws = new WebSocket(getWsUrl());

    const cleanup = () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    };

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'subscribe', jobId }));
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'job_update' && msg.job) {
          const job = msg.job as IngestJob;
          onProgress?.(job);

          if (job.status === 'COMPLETE') {
            settled = true;
            cleanup();
            resolve(job);
          } else if (job.status === 'FAILED') {
            settled = true;
            cleanup();
            reject(new Error(job.error ?? 'Ingest failed'));
          }
        }
      } catch {
        // Ignore parse errors
      }
    };

    ws.onerror = () => {
      if (!settled) {
        console.warn('[WS] Connection failed, falling back to polling');
        cleanup();
        pollFallback(jobId, onProgress).then(resolve).catch(reject);
        settled = true;
      }
    };

    ws.onclose = () => {
      if (!settled) {
        console.warn('[WS] Connection closed, falling back to polling');
        pollFallback(jobId, onProgress).then(resolve).catch(reject);
        settled = true;
      }
    };
  });
}

/** Polling fallback if WebSocket is unavailable */
async function pollFallback(
  jobId: string,
  onProgress?: (job: IngestJob) => void
): Promise<IngestJob> {
  return new Promise((resolve, reject) => {
    const interval = setInterval(async () => {
      try {
        const res = await fetch(`${BASE}/ingest/${jobId}`);
        if (!res.ok) throw new Error(`Job poll failed: ${res.status}`);
        const job = (await res.json()) as IngestJob;
        onProgress?.(job);
        if (job.status === 'COMPLETE') {
          clearInterval(interval);
          resolve(job);
        } else if (job.status === 'FAILED') {
          clearInterval(interval);
          reject(new Error(job.error ?? 'Ingest failed'));
        }
      } catch (err) {
        clearInterval(interval);
        reject(err);
      }
    }, 1500);
  });
}

export async function submitQuery(
  query: string,
  opts?: { chatId?: string; topK?: number; filterProject?: string; filterSender?: string }
): Promise<QueryResult> {
  const res = await fetch(`${BASE}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, ...opts }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message ?? data.error ?? 'Query failed');
  return data as QueryResult;
}
