import { DragEvent, ChangeEvent, useState } from 'react';
import { uploadFile } from '../api';
import { IngestResult } from '../types';
import './FileUpload.css';

export function FileUpload() {
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [result, setResult] = useState<IngestResult | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleFile(file: File) {
    if (!file.name.endsWith('.txt')) {
      setStatus('error');
      setErrorMsg('Only .txt WhatsApp export files are accepted.');
      return;
    }
    setStatus('loading');
    setResult(null);
    setErrorMsg('');
    try {
      const res = await uploadFile(file);
      setResult(res);
      setStatus('success');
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
        <input type="file" accept=".txt" onChange={onChange} />
        <div className="file-upload-icon">📁</div>
        <p><strong>Drag & drop</strong> your WhatsApp export here</p>
        <p>or click to browse · .txt files only · max 50 MB</p>
      </div>

      {status === 'loading' && (
        <div className="upload-status loading">Ingesting file…</div>
      )}
      {status === 'success' && result && (
        <div className="upload-status success">
          Ingested: <strong>{result.messagesParsed}</strong> messages,{' '}
          <strong>{result.chunksCreated}</strong> chunks ({result.processingTimeMs}ms)
          {result.systemMessagesRemoved > 0 && (
            <> · {result.systemMessagesRemoved} system messages removed</>
          )}
        </div>
      )}
      {status === 'error' && (
        <div className="upload-status error">{errorMsg}</div>
      )}
    </div>
  );
}
