import { useEffect, useState } from 'react';
import { api, fmtDate, fmtTokens, type SessionSummary, type SearchHit } from '../api';

export function Sessions() {
  const [rows, setRows] = useState<SessionSummary[]>([]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [repo, setRepo] = useState('');
  useEffect(() => {
    api.sessions().then(setRows);
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => api.search(q).then(setHits), 250);
    return () => clearTimeout(t);
  }, [q]);

  const repos = [...new Set(rows.map((r) => r.repository ?? ''))].sort();
  const shown = rows.filter((r) => !repo || r.repository === repo);
  const short = (p: string | null) => p?.split('/').pop() ?? '';

  return (
    <section>
      <div className="toolbar">
        <input placeholder="Search sessions and lessons…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={repo} onChange={(e) => setRepo(e.target.value)}>
          <option value="">All repositories</option>
          {repos.map((r) => (
            <option key={r} value={r}>{short(r) || '(unknown)'}</option>
          ))}
        </select>
        <span className="muted">{shown.length} sessions</span>
      </div>
      {hits && (
        <div className="card">
          <h3>Search results</h3>
          {hits.length === 0 && <p className="muted">Nothing found.</p>}
          <ul className="hits">
            {hits.map((h, i) => (
              <li key={i}>
                <a href={`#/session/${h.sessionId}${h.eventId ? `/${h.eventId}` : ''}`}>
                  <span className={`tag ${h.kind}`}>{h.kind}</span> {h.title ?? h.sessionId.slice(0, 8)} <span className="muted">{fmtDate(h.startedAt)}</span>
                </a>
                <div className="snippet">{h.snippet}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <table>
        <thead>
          <tr><th>Date</th><th>Session</th><th>Repo</th><th className="num">Turns</th><th className="num">Tools</th><th className="num">Errors</th><th className="num">Tokens</th><th>Status</th></tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.id}>
              <td className="mono">{fmtDate(s.startedAt)}</td>
              <td><a href={`#/session/${s.id}`}>{s.title ?? <span className="mono">{s.id.slice(0, 8)}</span>}</a></td>
              <td>{short(s.repository)}</td>
              <td className="num">{s.userMessages}</td>
              <td className="num">{s.toolCalls}</td>
              <td className="num">{s.toolErrors}</td>
              <td className="num">{fmtTokens(s.tokensIn)}</td>
              <td><span className={`tag ${s.status}`}>{s.status}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
