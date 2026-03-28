import { QueryResult } from '../types';
import './AnswerCard.css';

interface Props {
  answer: QueryResult;
}

const INTENT_LABEL: Record<string, string> = {
  PROJECT_STATE: 'Project State',
  BLOCKERS: 'Blockers',
  TIMELINE: 'Timeline',
  OWNERSHIP: 'Ownership',
  MARKET: 'Market',
  GENERAL: 'General',
};

export function AnswerCard({ answer }: Props) {
  const r = answer.response;
  const blockers = r.open_issues.filter((i) => i.is_blocker);
  const nonBlockers = r.open_issues.filter((i) => !i.is_blocker);

  return (
    <div className="answer-card">
      <div className="answer-card-header">
        <span className="answer-query">"{answer.query}"</span>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <span className="intent-badge">{INTENT_LABEL[r.intent] ?? r.intent}</span>
          <span className={`confidence-badge ${r.confidence}`}>{r.confidence}</span>
        </div>
      </div>

      <p className="answer-summary">{r.summary}</p>

      {r.confidence_reason && (
        <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '-0.5rem' }}>
          {r.confidence_reason}
        </p>
      )}

      {/* Current State */}
      {(r.current_state.phase || r.current_state.key_facts.length > 0) && (
        <div className="answer-section">
          <h4>Current State{r.current_state.phase ? ` — ${r.current_state.phase}` : ''}</h4>
          {r.current_state.last_updated && (
            <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0 0 0.5rem' }}>
              Last updated: {r.current_state.last_updated}
            </p>
          )}
          {r.current_state.key_facts.length > 0 && (
            <ul className="bullet-list">
              {r.current_state.key_facts.map((f, i) => <li key={i}>{f}</li>)}
            </ul>
          )}
        </div>
      )}

      {/* Blockers */}
      {blockers.length > 0 && (
        <div className="answer-section blocker-section">
          <h4>Deal Blockers ({blockers.length})</h4>
          <ul className="issue-list">
            {blockers.map((b, i) => (
              <li key={i} className="issue-item blocker">
                <span className="issue-text">{b.issue}</span>
                <span className={`issue-status ${b.status}`}>{b.status}</span>
                {b.raised_by && <span className="issue-meta">Raised by {b.raised_by}{b.raised_on ? ` on ${b.raised_on}` : ''}</span>}
                {b.owner && <span className="issue-meta">Owner: {b.owner}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Open Issues */}
      {nonBlockers.length > 0 && (
        <div className="answer-section">
          <h4>Open Issues ({nonBlockers.length})</h4>
          <ul className="issue-list">
            {nonBlockers.map((issue, i) => (
              <li key={i} className="issue-item">
                <span className="issue-text">{issue.issue}</span>
                <span className={`issue-status ${issue.status}`}>{issue.status}</span>
                {issue.raised_by && <span className="issue-meta">Raised by {issue.raised_by}{issue.raised_on ? ` on ${issue.raised_on}` : ''}</span>}
                {issue.owner && <span className="issue-meta">Owner: {issue.owner}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Timeline */}
      {r.timeline.length > 0 && (
        <div className="answer-section">
          <h4>Timeline</h4>
          <ol className="timeline-list">
            {r.timeline.map((ev, i) => (
              <li key={i}>
                <span className="timeline-date">{ev.date}</span>
                {ev.event}
                {ev.sender && <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}> · {ev.sender}</span>}
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Ownership */}
      {r.ownership.length > 0 && (
        <div className="answer-section">
          <h4>Ownership</h4>
          <ul className="bullet-list">
            {r.ownership.map((o, i) => (
              <li key={i}><strong>{o.person}</strong> — {o.responsibility}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Market Context */}
      {r.market_context.points.length > 0 && (
        <div className="answer-section">
          <h4>Market Context
            {r.market_context.sourced_from === 'web_search' && (
              <span style={{ fontSize: '0.72rem', fontWeight: 400, marginLeft: '0.5rem', color: 'var(--text-muted)' }}>via web search</span>
            )}
          </h4>
          <ul className="bullet-list">
            {r.market_context.points.map((p, i) => <li key={i}>{p}</li>)}
          </ul>
        </div>
      )}

      {/* Gaps */}
      {r.gaps.length > 0 && (
        <div className="answer-section">
          <h4>Gaps / Caveats</h4>
          <ul className="bullet-list">
            {r.gaps.map((g, i) => <li key={i}>{g}</li>)}
          </ul>
        </div>
      )}

      {/* Low-confidence claims */}
      {r.low_confidence_claims.length > 0 && (
        <div className="answer-section">
          <h4>Low-confidence claims</h4>
          <ul className="bullet-list">
            {r.low_confidence_claims.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        </div>
      )}

      {/* Sources */}
      {answer.sourceChunks.length > 0 && (
        <details className="sources-details">
          <summary>{answer.sourceChunks.length} source chunk{answer.sourceChunks.length !== 1 ? 's' : ''}</summary>
          <pre>{answer.sourceChunks.join('\n\n---\n\n')}</pre>
        </details>
      )}
    </div>
  );
}
