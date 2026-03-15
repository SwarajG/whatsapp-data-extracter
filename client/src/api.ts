import { AnswerResponse, HealthStatus, IngestResult } from './types';

const BASE = '/api/v1';

export async function fetchHealth(): Promise<HealthStatus> {
  const res = await fetch(`${BASE}/health`);
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
  return res.json() as Promise<HealthStatus>;
}

export async function uploadFile(file: File): Promise<IngestResult> {
  const form = new FormData();
  form.append('file', file);
  // No Content-Type header — browser sets multipart boundary automatically
  const res = await fetch(`${BASE}/ingest`, { method: 'POST', body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message ?? data.error ?? 'Upload failed');
  return data as IngestResult;
}

export async function submitQuery(
  query: string,
  opts?: { topK?: number; filterProject?: string; filterSender?: string }
): Promise<AnswerResponse> {
  const res = await fetch(`${BASE}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, ...opts }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message ?? data.error ?? 'Query failed');
  return data as AnswerResponse;
}
