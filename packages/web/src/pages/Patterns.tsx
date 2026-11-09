import { useEffect, useState } from 'react';
import { api, type Patterns as P } from '../api';
import { ChevronDownIcon, DisclosureChevronIcon } from '../icons';

const HEAT_ALPHA = [0, 0.1, 0.18, 0.27, 0.36, 0.45, 0.52];
const heatAlpha = (n: number) => (n <= 0 ? 0 : HEAT_ALPHA[Math.min(n, HEAT_ALPHA.length - 1)]);

export function Patterns() {
  const [p, setP] = useState<P | null>(null);
  const [weeks, setWeeks] = useState(8);
  const [showPrevious, setShowPrevious] = useState(false);
  useEffect(() => {
    api.patterns(weeks).then(setP);
  }, [weeks]);
  if (!p) return <p className="muted">Loading…</p>;
  const cats = [...new Set(p.allTime.map((c) => c.category))];
  const byWeek = p.weeks.map((w) => ({ ...w, map: Object.fromEntries(cats.map((c) => [c, w.categories.filter((x) => x.category === c).reduce((a, x) => a + x.count, 0)])) }));
  const rootCauseSegments = (cat: string) => {
    const rows = p.allTime.filter((c) => c.category === cat);
    const total = rows.reduce((a, r) => a + r.count, 0);
    if (total === 0) return null;
    const known = rows.filter((r) => r.rootCause);
    if (known.length === 0) return { unclassified: true as const, segs: [] as Array<{ rc: string; pct: number }>, label: 'unclassified' };
    const order = ['developer', 'agent', 'environment'] as const;
    const segs = order
      .map((rc) => ({ rc, count: rows.find((r) => r.rootCause === rc)?.count ?? 0 }))
      .filter((s) => s.count > 0)
      .map((s) => ({ ...s, pct: Math.round((s.count / total) * 100) }));
    return { unclassified: false as const, segs, label: segs.map((s) => `${s.rc} ${s.pct}%`).join(' · ') };
  };
  const a = p.adoption;
  const frictionThisWeek = (byWeek[0]?.categories ?? []).filter((c) => c.category !== 'effective-practice').reduce((s, c) => s + c.count, 0);
  const frictionLastWeek = (byWeek[1]?.categories ?? []).filter((c) => c.category !== 'effective-practice').reduce((s, c) => s + c.count, 0);
  const tile = (label: string, value: number) => (
    <div className="stat-tile">
      <span className="section-label">{label}</span>
      <span className={`value ${value === 0 ? 'zero' : ''}`}>{value}</span>
    </div>
  );

  return (
    <main>
      <div className="page-header">
        <div className="titles">
          <h1>Patterns</h1>
          <p>Recurring friction across sessions, by week and root cause</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <label htmlFor="weeks" className="muted" style={{ fontSize: 13 }}>
            Range
          </label>
          <div className="select-wrap">
            <select id="weeks" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              <option value={4}>Last 4 weeks</option>
              <option value={8}>Last 8 weeks</option>
              <option value={12}>Last 12 weeks</option>
            </select>
            <ChevronDownIcon />
          </div>
        </div>
      </div>

      <section className="card">
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <h2 className="section-label">This week's reflection</h2>
          <span className="mono" style={{ fontSize: 12, color: 'var(--text-3)' }}>
            Week of {p.reflection.weekStart}
          </span>
        </div>
        <div className="reflection-cols">
          <div className="reflection-stat">
            <span className="value">
              {p.reflection.sessions} <span className="unit">sessions</span>
            </span>
            <span className="sub">previous week {p.reflection.previousSessions}</span>
          </div>
          <div className="reflection-stat">
            <span className="value">
              {frictionThisWeek} <span className="unit">friction observations</span>
            </span>
            <span className="sub">previous week {frictionLastWeek}</span>
          </div>
          <div className="reflection-stat">
            <span className="value">
              {p.reflection.openRecommendations} <span className="unit">recommendations</span>
            </span>
            <a href="#/recommendations" style={{ fontSize: 13 }}>
              pending your review →
            </a>
          </div>
        </div>
        <button type="button" className="disclosure-link" aria-expanded={showPrevious} onClick={() => setShowPrevious((v) => !v)}>
          <DisclosureChevronIcon />
          <span>Previous week</span>
        </button>
        {showPrevious && <pre className="reflection" style={{ margin: 0, fontFamily: 'inherit', whiteSpace: 'pre-wrap', color: 'var(--text-2)', fontSize: 13 }}>{p.previousReflection.text}</pre>}
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h2 className="section-label">Recommendation adoption</h2>
        <div className="stat-strip adoption">
          {tile('Proposed', a.total)}
          {tile('Approved', a.approved)}
          {tile('Rejected', a.rejected)}
          {tile('Completed', a.completed)}
          {tile('Useful', a.useful)}
          {tile('Incorrect', a.incorrect)}
        </div>
      </section>

      <section className="card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <h2 className="section-label">Observations by category and week</h2>
          <div className="legend">
            <span className="label">Root cause</span>
            <span className="swatch">
              <i className="developer" /> developer
            </span>
            <span className="swatch">
              <i className="agent" /> agent
            </span>
            <span className="swatch">
              <i className="environment" /> environment
            </span>
            <span className="swatch">
              <i className="unclassified" /> unclassified
            </span>
          </div>
        </div>

        {cats.length === 0 && <p className="muted">No observations yet.</p>}
        {cats.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table className="patterns">
              <thead>
                <tr>
                  <th scope="col" className="category-col">
                    Category
                  </th>
                  {byWeek.map((w) => (
                    <th key={w.weekStart} scope="col">
                      <div className="week-date">{w.weekStart.slice(5)}</div>
                      <div className="week-sessions">{w.sessions}s</div>
                    </th>
                  ))}
                  <th scope="col" className="all-col">
                    All
                  </th>
                  <th scope="col" className="root-col">
                    Root cause
                  </th>
                </tr>
              </thead>
              <tbody>
                {cats.map((c) => {
                  const rc = rootCauseSegments(c);
                  return (
                    <tr key={c}>
                      <th scope="row">{c}</th>
                      {byWeek.map((w) => {
                        const n = w.map[c] || 0;
                        return (
                          <td key={w.weekStart}>
                            <div className="heat-cell" style={n > 0 ? { background: `rgba(var(--heat-rgb), ${heatAlpha(n)})` } : undefined}>
                              {n > 0 ? n : ''}
                            </div>
                          </td>
                        );
                      })}
                      <td className="all-col">{p.allTime.filter((x) => x.category === c).reduce((s, x) => s + x.count, 0)}</td>
                      <td className="root-col">
                        <div className="root-cause-bar">
                          <div className={`bar ${rc?.unclassified ? 'unclassified' : ''}`}>
                            {rc && !rc.unclassified && rc.segs.map((s) => <span key={s.rc} className={s.rc ?? ''} style={{ flex: s.pct }} />)}
                          </div>
                          <span className="label">{rc?.label ?? ''}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="footnote">Columns are ISO weeks, newest first; the small number under each week is how many sessions it had.</p>
      </section>
    </main>
  );
}
