import { useEffect, useState } from 'react';
import { api, type Patterns as P } from '../api';

export function Patterns() {
  const [p, setP] = useState<P | null>(null);
  const [weeks, setWeeks] = useState(8);
  useEffect(() => {
    api.patterns(weeks).then(setP);
  }, [weeks]);
  if (!p) return <p className="muted">Loading…</p>;
  const cats = [...new Set(p.allTime.map((c) => c.category))];
  const byWeek = p.weeks.map((w) => ({ ...w, map: Object.fromEntries(cats.map((c) => [c, w.categories.filter((x) => x.category === c).reduce((a, x) => a + x.count, 0)])) }));
  const rootCause = (cat: string) => {
    const rows = p.allTime.filter((c) => c.category === cat);
    const total = rows.reduce((a, r) => a + r.count, 0);
    return rows.map((r) => `${r.rootCause ?? '?'} ${Math.round((r.count / total) * 100)}%`).join(', ');
  };
  const a = p.adoption;
  return (
    <section>
      <div className="toolbar">
        <label>Weeks <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>{[4, 8, 12, 26].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
      </div>
      <div className="card">
        <h3>This week's reflection</h3>
        <pre className="reflection">{p.reflection.text}</pre>
        <details><summary>Previous week</summary><pre className="reflection">{p.previousReflection.text}</pre></details>
      </div>
      <div className="card">
        <h3>Recommendation adoption</h3>
        <div className="signals">
          <span>{a.total} proposed</span><span>{a.approved} approved</span><span>{a.rejected} rejected</span>
          <span>{a.completed} completed</span><span>{a.useful} useful</span><span>{a.incorrect} incorrect</span>
        </div>
      </div>
      <div className="card">
        <h3>Observations by category and week</h3>
        {cats.length === 0 && <p className="muted">No observations yet.</p>}
        {cats.length > 0 && (
          <table className="patterns">
            <thead><tr><th>Category</th>{byWeek.map((w) => <th key={w.weekStart} className="num">{w.weekStart.slice(5)}<br /><span className="muted">{w.sessions}s</span></th>)}<th className="num">All</th><th>Root cause</th></tr></thead>
            <tbody>
              {cats.map((c) => (
                <tr key={c}>
                  <td><span className="tag">{c}</span></td>
                  {byWeek.map((w) => <td key={w.weekStart} className={`num heat h${Math.min(4, w.map[c])}`}>{w.map[c] || ''}</td>)}
                  <td className="num">{p.allTime.filter((x) => x.category === c).reduce((s, x) => s + x.count, 0)}</td>
                  <td className="muted">{rootCause(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="muted">Columns are ISO weeks (newest first); "Ns" = sessions that week. Root cause: developer / agent / environment share.</p>
      </div>
    </section>
  );
}
