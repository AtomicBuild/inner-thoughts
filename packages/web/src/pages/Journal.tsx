import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api';
import { SearchIcon } from '../icons';

export function Journal() {
  const [rows, setRows] = useState<Array<{ entryId: string; sessionId: string; title: string | null; repository: string | null; startedAt: string; task: string; learning: string }>>([]);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    api.journal().then(setRows);
  }, []);
  const q = filter.trim().toLowerCase();
  const shown = q ? rows.filter((r) => `${r.title} ${r.task} ${r.learning}`.toLowerCase().includes(q)) : rows;
  const short = (p: string | null) => p?.split('/').pop() ?? '';

  return (
    <main>
      <div className="page-header">
        <div className="titles">
          <h1>Journal</h1>
          <p>{rows.length} entries · one lesson per analyzed session</p>
        </div>
        <div className="input-icon-wrap" style={{ flex: '0 1 320px', minWidth: 220 }}>
          <label htmlFor="filter" className="sr-only">
            Filter lessons
          </label>
          <SearchIcon />
          <input id="filter" type="search" placeholder="Filter lessons…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {shown.length === 0 && <p className="muted">No journal entries yet.</p>}
        {shown.map((r) => (
          <article key={r.entryId} className="journal-entry">
            <div className="meta">
              <time className="mono">{fmtDate(r.startedAt).replace(' ', ' · ')}</time>
              <span className="repo">{short(r.repository)}</span>
            </div>
            <div className="body">
              <h2>
                <a href={`#/session/${r.sessionId}`}>{r.title ?? r.sessionId.slice(0, 8)}</a>
              </h2>
              <p className="task">
                <span className="section-label" style={{ display: 'inline', marginRight: 8 }}>
                  Task
                </span>
                {r.task}
              </p>
              <p className="lesson list">{r.learning}</p>
            </div>
          </article>
        ))}
      </div>
    </main>
  );
}
