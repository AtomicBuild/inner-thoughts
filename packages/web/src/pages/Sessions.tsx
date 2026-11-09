import { useEffect, useState } from 'react';
import { api, fmtDate, fmtTokens, type SessionSummary, type SearchHit } from '../api';
import { SearchIcon, ChevronDownIcon } from '../icons';

export function Sessions() {
  const [rows, setRows] = useState<SessionSummary[]>([]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [repo, setRepo] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'analyzed' | 'captured'>('all');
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
  const short = (p: string | null) => p?.split('/').pop() ?? '';
  const byRepo = rows.filter((r) => !repo || r.repository === repo);
  const shown = byRepo.filter((r) => statusFilter === 'all' || r.status === statusFilter);
  const lastCapture = rows.reduce<string | null>((latest, r) => (!latest || r.startedAt > latest ? r.startedAt : latest), null);

  return (
    <main>
      <div className="page-header">
        <div className="titles">
          <h1>Sessions</h1>
          <p>
            {rows.length} sessions across {repos.length} repositories
            {lastCapture && <> · last capture {fmtDate(lastCapture)}</>}
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Filter by status">
          {([
            ['all', 'All', byRepo.length],
            ['analyzed', 'Analyzed', byRepo.filter((r) => r.status === 'analyzed').length],
            ['captured', 'Captured', byRepo.filter((r) => r.status === 'captured').length],
          ] as const).map(([key, label, count]) => (
            <button key={key} type="button" aria-pressed={statusFilter === key} onClick={() => setStatusFilter(key)}>
              {label} <span className="count">{count}</span>
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <label htmlFor="q" className="sr-only">
          Search sessions and lessons
        </label>
        <div className="input-icon-wrap" style={{ flex: '1 1 320px', maxWidth: 420 }}>
          <SearchIcon />
          <input id="q" type="search" placeholder="Search sessions and lessons…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label htmlFor="repo" className="sr-only">
          Repository
        </label>
        <div className="select-wrap" style={{ flex: '0 0 200px' }}>
          <select id="repo" value={repo} onChange={(e) => setRepo(e.target.value)}>
            <option value="">All repositories</option>
            {repos.map((r) => (
              <option key={r} value={r}>
                {short(r) || '(unknown)'}
              </option>
            ))}
          </select>
          <ChevronDownIcon />
        </div>
      </div>

      {hits && (
        <div className="card">
          <h2 className="card-title">Search results</h2>
          {hits.length === 0 && <p className="muted">Nothing found.</p>}
          <ul className="hits">
            {hits.map((h, i) => (
              <li key={i}>
                <a href={`#/session/${h.sessionId}${h.eventId ? `/${h.eventId}` : ''}`}>
                  <span className="tag-pill">{h.kind}</span> {h.title ?? h.sessionId.slice(0, 8)} <span className="muted">{fmtDate(h.startedAt)}</span>
                </a>
                <div className="snippet">{h.snippet}</div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="table-card">
        <div className="table-inner">
          <div className="table-row head">
            <div>Date</div>
            <div>Session</div>
            <div className="num">Turns</div>
            <div className="num">Tools</div>
            <div className="num">Errors</div>
            <div className="num">Tokens</div>
            <div style={{ textAlign: 'right' }}>Status</div>
          </div>
          {shown.map((s) => (
            <div key={s.id} className="table-row">
              <div className="date">
                <div className="day">{fmtDate(s.startedAt).slice(0, 10)}</div>
                <div>{fmtDate(s.startedAt).slice(11)}</div>
              </div>
              <div className="session-cell">
                <a href={`#/session/${s.id}`}>{s.title ?? s.id.slice(0, 8)}</a>
                <span className="repo">{short(s.repository)}</span>
              </div>
              <div className="num">
                <span className="num-label">Turns </span>{s.userMessages}
              </div>
              <div className="num">
                <span className="num-label">Tools </span>{s.toolCalls}
              </div>
              <div className={`num ${s.toolErrors === 0 ? 'zero' : 'warn'}`}>
                <span className="num-label">Errors </span>{s.toolErrors}
              </div>
              <div className="num">
                <span className="num-label">Tokens </span>{fmtTokens(s.tokensIn)}
              </div>
              <div className="status-col">
                {s.status === 'analyzed' ? (
                  <span className="status-dot analyzed">
                    <i /> Analyzed
                  </span>
                ) : (
                  <span className="status-dot captured">
                    <i /> Captured
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="list-footer">
        <span>
          Showing {shown.length} of {rows.length} sessions
        </span>
      </div>
    </main>
  );
}
