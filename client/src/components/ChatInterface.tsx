import { KeyboardEvent, useState } from 'react';
import { submitQuery } from '../api';
import { HistoryEntry } from '../types';
import { AnswerCard } from './AnswerCard';
import './ChatInterface.css';

interface ChatInterfaceProps {
  chatId?: string;
}

export function ChatInterface({ chatId }: ChatInterfaceProps) {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<HistoryEntry[]>([]);

  async function handleSubmit() {
    const q = input.trim();
    if (!q || loading) return;
    setLoading(true);
    setError('');
    try {
      const answer = await submitQuery(q, chatId ? { chatId } : undefined);
      const entry: HistoryEntry = {
        id: crypto.randomUUID(),
        query: q,
        answer,
        timestamp: new Date(),
      };
      setHistory((prev) => [entry, ...prev]);
      setInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Query failed');
    } finally {
      setLoading(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  }

  return (
    <div className="chat-interface">
      <div className="chat-input-row">
        <textarea
          className="chat-textarea"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Ask about project state, blockers, timeline, ownership…"
          disabled={loading}
        />
        <button className="chat-submit-btn" onClick={handleSubmit} disabled={loading || !input.trim()}>
          {loading ? '…' : '➤'}
        </button>
      </div>
      <p className="chat-hint">Enter to submit · Shift+Enter for newline</p>

      {error && <div className="chat-error">{error}</div>}
      {loading && <div className="chat-loading">Thinking…</div>}

      <div className="chat-history">
        {history.map((entry) => (
          <AnswerCard key={entry.id} answer={entry.answer} />
        ))}
      </div>
    </div>
  );
}
