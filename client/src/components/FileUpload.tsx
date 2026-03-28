import { DragEvent, ChangeEvent, useState } from 'react';
import { uploadFile } from '../api';
import { IngestJob, IngestResult, MediaProgress } from '../types';
import './FileUpload.css';

const PHASE_LABELS: Record<string, string> = {
  PENDING: 'Queued…',
  EXTRACTING_ZIP: 'Extracting ZIP…',
  PARSING: 'Parsing messages…',
  MEDIA_EXTRACTION: 'Extracting media content…',
  MEDIA_LINKING: 'Linking media to messages…',
  CHUNKING: 'Chunking…',
  ENTITY_DISCOVERY: 'Discovering entities…',
  TOPIC_THREADING: 'Threading topics…',
  EMBEDDING: 'Embedding…',
  INDEXING: 'Indexing…',
  BM25_BUILD: 'Building search index…',
  COMPLETE: 'Complete',
  FAILED: 'Failed',
};

interface FileUploadProps {
  onChatIdChange?: (chatId: string) => void;
}

export function FileUpload({ onChatIdChange }: FileUploadProps) {
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [phase, setPhase] = useState('');
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<IngestResult | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [mediaProgress, setMediaProgress] = useState<MediaProgress | null>(null);
  const [showFailedFiles, setShowFailedFiles] = useState(false);

  async function handleFile(file: File) {
    if (!file.name.endsWith('.txt') && !file.name.endsWith('.zip')) {
      setStatus('error');
      setErrorMsg('Only .txt or .zip WhatsApp export files are accepted.');
      return;
    }
    setStatus('loading');
    setResult(null);
    setErrorMsg('');
    setPhase('PENDING');
    setProgress(0);
    setMediaProgress(null);
    try {
      const job = await uploadFile(file, (j: IngestJob) => {
        setPhase(j.status);
        setProgress(j.progress);
        setMediaProgress(j.mediaProgress ?? null);
      });
      setResult(job.result ?? null);
      setStatus('success');
      if (job.chatId) onChatIdChange?.(job.chatId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload failed');
      setStatus('error');
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }

  function onChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    e.target.value = '';
  }

  return (
    <div>
      <div
        className={`file-upload ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input type="file" accept=".txt,.zip" onChange={onChange} />
        <div className="file-upload-icon">📁</div>
        <p><strong>Drag & drop</strong> your WhatsApp export here</p>
        <p>or click to browse · .txt or .zip · max 2 GB</p>
      </div>

      {status === 'loading' && (
        <div className="upload-status loading">
          {phase === 'MEDIA_EXTRACTION' && mediaProgress
            ? `Processing media: ${mediaProgress.completed}/${mediaProgress.total} files${mediaProgress.failed > 0 ? ` (${mediaProgress.failed} failed)` : ''}`
            : (PHASE_LABELS[phase] ?? phase)}
          {progress > 0 && progress < 100 && <span> ({progress}%)</span>}
        </div>
      )}
      {status === 'success' && result && (
        <div className="upload-status success">
          Ingested: <strong>{result.messagesParsed}</strong> messages,{' '}
          <strong>{result.chunksCreated}</strong> chunks ({result.processingTimeMs}ms)
          {result.systemMessagesRemoved > 0 && (
            <> · {result.systemMessagesRemoved} system messages removed</>
          )}
          {result.mediaStats && result.mediaStats.parsed > 0 && (
            <> · {result.mediaStats.parsed} media files parsed</>
          )}
          {result.mediaStats && result.mediaStats.failedFiles?.length > 0 && (
            <>
              {' · '}
              <button
                className="failed-files-toggle"
                onClick={() => setShowFailedFiles((v) => !v)}
              >
                {result.mediaStats.failedFiles.length} file{result.mediaStats.failedFiles.length > 1 ? 's' : ''} could not be parsed
                {showFailedFiles ? ' ▲' : ' ▼'}
              </button>
              {showFailedFiles && (
                <ul className="failed-files-list">
                  {result.mediaStats.failedFiles.map((f, i) => (
                    <li key={i}>
                      <span className="failed-file-name">{f.fileName}</span>
                      <span className="failed-file-reason">{f.reason}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {status === 'success' && !result && (
        <div className="upload-status success">File ingested successfully.</div>
      )}
      {status === 'error' && (
        <div className="upload-status error">{errorMsg}</div>
      )}
    </div>
  );
}
