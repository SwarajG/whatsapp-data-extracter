import { AnswerResponse } from '../types';
import './AnswerCard.css';

interface Props {
  answer: AnswerResponse;
}

export function AnswerCard({ answer }: Props) {
  return (
    <div className="answer-card">
      <div className="answer-card-header">
        <span className="answer-query">"{answer.query}"</span>
        <span className={`confidence-badge ${answer.confidence}`}>{answer.confidence}</span>
      </div>

      <p className="answer-summary">{answer.summary}</p>

      {answer.tenders.length > 0 && (
        <div className="answer-section">
          <h4>Tenders ({answer.tenders.length})</h4>
          <table className="tenders-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Status</th>
                <th>Value</th>
                <th>Winner / Notes</th>
              </tr>
            </thead>
            <tbody>
              {answer.tenders.map((t, i) => (
                <tr key={i}>
                  <td>
                    <strong>{t.projectName}</strong>
                    {t.client && <><br /><span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>{t.client}</span></>}
                  </td>
                  <td>
                    <span className={`status-badge ${t.status}`}>{t.status}</span>
                  </td>
                  <td>{t.l1Value ?? t.estimatedValue ?? '—'}</td>
                  <td>
                    {t.winner && <div>{t.winner}</div>}
                    {t.pqCriteria && <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>PQ: {t.pqCriteria}</div>}
                    {t.bidDeadline && <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Due: {t.bidDeadline}</div>}
                    {t.keyNotes.length > 0 && (
                      <ul style={{ margin: '2px 0 0 0', paddingLeft: '1rem', fontSize: '0.72rem' }}>
                        {t.keyNotes.map((n, j) => <li key={j}>{n}</li>)}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {answer.timeline.length > 0 && (
        <div className="answer-section">
          <h4>Timeline</h4>
          <ol className="timeline-list">
            {answer.timeline.map((ev, i) => (
              <li key={i}>
                <span className="timeline-date">{ev.date}</span>
                {ev.event}
                {ev.sender && <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}> · {ev.sender}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}

      {answer.patterns.length > 0 && (
        <div className="answer-section">
          <h4>Patterns</h4>
          <ul className="bullet-list">
            {answer.patterns.map((p, i) => <li key={i}>{p}</li>)}
          </ul>
        </div>
      )}

      {answer.gaps.length > 0 && (
        <div className="answer-section">
          <h4>Gaps / Caveats</h4>
          <ul className="bullet-list">
            {answer.gaps.map((g, i) => <li key={i}>{g}</li>)}
          </ul>
        </div>
      )}

      {answer.lowConfidenceClaims.length > 0 && (
        <div className="answer-section">
          <h4>Low-confidence claims</h4>
          <ul className="bullet-list">
            {answer.lowConfidenceClaims.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        </div>
      )}

      {answer.sourceChunks.length > 0 && (
        <details className="sources-details">
          <summary>{answer.sourceChunks.length} source chunk{answer.sourceChunks.length !== 1 ? 's' : ''}</summary>
          <pre>{answer.sourceChunks.join('\n\n---\n\n')}</pre>
        </details>
      )}
    </div>
  );
}
