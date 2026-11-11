import { useEffect, useState } from 'react';
import { api, type SessionSummary } from '../api';

// Every captured session, one line each, grouped by month. Lives in Settings:
// the day-to-day goes through Review and the header search, this list is for
// checking what was captured and for reaching a session to delete it.
const AGENT_LABELS: Record<string, string> = { 'claude-code': 'Claude Code', cursor: 'Cursor', codex: 'Codex' };
const agentLabel = (a: string) => AGENT_LABELS[a] ?? a;
type Row = SessionSummary & { learning: string | null; pending: number };

export function Sessions() {
  const [rows, setRows] = useState<Row[]>([]);
  const [repo, setRepo] = useState('');
  const [agent, setAgent] = useState('');
  const [onlyAnalyzed, setOnlyAnalyzed] = useState(false);
  useEffect(() => {
    Promise.all([api.sessions(), api.journal(), api.recommendations()]).then(([sessions, journal, recs]) => {
      const learning = new Map(journal.map((j) => [j.sessionId, j.learning]));
      const pending = new Map<string, number>();
      for (const r of recs) if (r.approval === 'pending') pending.set(r.sessionId, (pending.get(r.sessionId) ?? 0) + 1);
      setRows(sessions.map((s) => ({ ...s, learning: learning.get(s.id) ?? null, pending: pending.get(s.id) ?? 0 })));
    });
  }, []);

  const repos = [...new Set(rows.map((r) => r.repository ?? ''))].sort();
  const agents = [...new Set(rows.map((r) => r.agent))].sort();
  const shown = rows.filter((r) => (!repo || r.repository === repo) && (!agent || r.agent === agent) && (!onlyAnalyzed || r.learning !== null));
  const short = (p: string | null) => p?.split('/').pop() ?? '';
  const toReview = shown.reduce((a, r) => a + r.pending, 0);
  const monthName = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const months: Array<[string, Row[]]> = [];
  for (const r of shown) {
    const m = monthName(r.startedAt);
    const last = months[months.length - 1];
    if (last && last[0] === m) last[1].push(r);
    else months.push([m, [r]]);
  }

  return (
    <div className="card">
      <h3>Captured sessions</h3>
      <p className="muted">{rows.length} sessions, {rows.filter((r) => r.learning).length} with a journal entry. Open one to re-analyze or delete it.</p>
      <div className="toolbar">
        <select value={repo} onChange={(e) => setRepo(e.target.value)}>
          <option value="">All repositories</option>
          {repos.map((r) => (
            <option key={r} value={r}>{short(r) || '(unknown)'}</option>
          ))}
        </select>
        <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent">
          <option value="">All agents</option>
          {agents.map((a) => (
            <option key={a} value={a}>{agentLabel(a)}</option>
          ))}
        </select>
        <label className="muted">
          <input type="checkbox" checked={onlyAnalyzed} onChange={(e) => setOnlyAnalyzed(e.target.checked)} /> analyzed only
        </label>
        <span className="muted">
          {shown.length} sessions{toReview ? ` · ${toReview} to review` : ''}
        </span>
      </div>
      {months.map(([month, list]) => (
        <div key={month} className="month">
          <h3>{month}</h3>
          <ul className="sessions">
            {list.map((s) => (
              <li key={s.id} className={s.learning ? '' : 'quiet'}>
                <span className="mono muted day">{s.startedAt.slice(8, 10)}</span>
                <a href={`#/session/${s.id}`} title={s.learning ?? undefined}>{s.title ?? <span className="mono">{s.id.slice(0, 8)}</span>}</a>
                <span className="muted">{short(s.repository)}</span>
                <span className="tag">{agentLabel(s.agent)}</span>
                {s.pending > 0 && <span className="tag pending">{s.pending} to review</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
