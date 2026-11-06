import { useEffect, useState } from 'react';
import { api, fmtDate } from '../api';

export function Journal() {
  const [rows, setRows] = useState<Array<{ entryId: string; sessionId: string; title: string | null; repository: string | null; startedAt: string; task: string; learning: string }>>([]);
  const [q, setQ] = useState('');
  useEffect(() => {
    api.journal().then(setRows);
  }, []);
  const shown = rows.filter((r) => !q || `${r.title} ${r.task} ${r.learning}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <section>
      <div className="toolbar">
        <input placeholder="Filter lessons…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="muted">{shown.length} entries</span>
      </div>
      {shown.length === 0 && <p className="muted">No journal entries yet. Analyze a session first.</p>}
      {shown.map((r) => (
        <div key={r.entryId} className="card">
          <div className="muted">{fmtDate(r.startedAt)} · {r.repository?.split('/').pop()}</div>
          <h3><a href={`#/session/${r.sessionId}`}>{r.title ?? r.task}</a></h3>
          <p><b>Task:</b> {r.task}</p>
          <p><b>Lesson:</b> {r.learning}</p>
        </div>
      ))}
    </section>
  );
}
