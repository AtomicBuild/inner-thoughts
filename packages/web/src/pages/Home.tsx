import { useEffect, useState } from 'react';
import { api, type Dashboard, type Overview } from '../api';
import { Line, StackedBars } from './Charts';

// The Home answers one question: is the agent getting better, and what should
// I do about it now? Triage first when something is waiting, then the trend
// numbers, then the charts. Shared with the Claude Code pane (/inner), which
// draws the triage part; both read the same journal.
const short = (p: string | null) => p?.split('/').filter(Boolean).pop() ?? '';
const typeLabel = (t: string) => t.replace(/_/g, ' ');
const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round(((a - b) / b) * 100));
const weekLabel = (iso: string) => iso.slice(5).replace('-', '/');

function Tile({ label, value, sub, delta, lowerIsBetter }: { label: string; value: string; sub?: string; delta?: number | null; lowerIsBetter?: boolean }) {
  const good = delta === null || delta === undefined || delta === 0 ? null : lowerIsBetter ? delta < 0 : delta > 0;
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      <div className="tile-sub">
        {delta !== null && delta !== undefined && delta !== 0 && (
          <span className={`delta ${good ? 'good' : 'bad'}`}>{delta > 0 ? '▲' : '▼'} {Math.abs(delta)}%</span>
        )}
        {sub}
      </div>
    </div>
  );
}

export function Home() {
  const [repo, setRepo] = useState<string>(() => localStorage.getItem('it.repo') ?? '');
  const [o, setO] = useState<Overview | null>(null);
  const [d, setD] = useState<Dashboard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [why, setWhy] = useState(false);
  const [queue, setQueue] = useState<Overview['pending']>([]);
  const [last, setLast] = useState<{ id: string; proposedAction: string } | null>(null);
  const [asset, setAsset] = useState<{ filename: string; text: string } | null>(null);

  const load = (r: string) =>
    Promise.all([api.overview(r), api.dashboard(r)])
      .then(([ov, db]) => { setO(ov); setQueue(ov.pending); setD(db); setErr(null); })
      .catch((e) => setErr(String(e)));
  useEffect(() => { load(repo); }, [repo]);
  const pickRepo = (r: string) => { localStorage.setItem('it.repo', r); setRepo(r); setLast(null); setAsset(null); };

  if (err) return <p className="error">{err}</p>;
  if (!o || !d) return <p className="muted">Loading…</p>;

  const current = queue[0];
  const n = queue.length;
  const verdict = async (approval: 'approved' | 'rejected') => {
    if (!current) return;
    const done = current;
    setQueue((q) => q.filter((x) => x.id !== done.id));
    setWhy(false);
    setAsset(null);
    await api.updateRecommendation(done.id, { approval });
    setLast(approval === 'approved' ? { id: done.id, proposedAction: done.proposedAction } : null);
    load(repo);
  };
  const later = () => current && setQueue((q) => [...q.filter((x) => x.id !== current.id), current]);
  const copyRule = async () => {
    if (!last) return;
    const a = await api.asset(last.id);
    setAsset(a);
    await navigator.clipboard.writeText(a.text).catch(() => undefined);
  };

  const k = d.kpis;
  const labels = d.weeks.map((w) => weekLabel(w.weekStart));
  const fmtWeek = (i: number) => `Week of ${d.weeks[i].weekStart}`;
  const corr = k.correctionsPerSession;
  const fric = k.frictionPerSession;
  const perSession = (pick: (w: Dashboard['weeks'][number]) => number) => d.weeks.map((w) => (w.sessions === 0 ? null : Math.round((pick(w) / w.sessions) * 10) / 10));
  const series = [
    { key: 'developer', label: 'developer', color: 'var(--series-1)' },
    { key: 'agent', label: 'agent', color: 'var(--series-2)' },
    { key: 'environment', label: 'environment', color: 'var(--series-3)' },
  ];
  const causeValues = d.weeks.map((w) => [w.byCause.developer, w.byCause.agent, w.byCause.environment]);
  const f = d.funnel;
  const c = d.compare;
  const thisWeek = d.weeks[d.weeks.length - 1];

  return (
    <section className="home">
      <div className="toolbar">
        <select value={repo} onChange={(e) => pickRepo(e.target.value)}>
          <option value="">All repositories</option>
          {d.repositories.map((r) => (
            <option key={r} value={r}>{short(r)}</option>
          ))}
        </select>
        <span className="muted">{k.sessions} sessions captured · {k.analyzed} analyzed · this week {thisWeek.sessions}</span>
      </div>

      {current && (
        <div className="card review">
          <div className="muted small">
            To review · {typeLabel(current.assetType)} · {current.title ?? `session ${current.sessionId.slice(0, 8)}`} · {current.startedAt.slice(0, 10)}
            {!repo && current.repository ? ` · ${short(current.repository)}` : ''}{n > 1 ? ` · 1 of ${n}` : ''}
          </div>
          <p className="action">{current.proposedAction}</p>
          {why && current.learning && <p className="muted">{current.learning}</p>}
          <div className="actions">
            <button onClick={() => verdict('approved')}>Approve</button>
            <button className="ghost" onClick={() => verdict('rejected')}>Reject</button>
            {n > 1 && <button className="link" onClick={later}>Later</button>}
            {current.learning && <button className="link" onClick={() => setWhy(!why)}>{why ? 'Hide why' : 'Why?'}</button>}
          </div>
        </div>
      )}
      {last && (
        <div className="card approved-note">
          <span className="tag approved">approved</span> {last.proposedAction}
          <div className="actions">
            <button className="ghost" onClick={copyRule}>{asset ? 'Copied' : 'Copy rule'}</button>
            {asset && <span className="muted">Paste into <b>{asset.filename}</b>.</span>}
            <button className="link" onClick={() => setLast(null)}>Dismiss</button>
          </div>
          {asset && <pre className="asset-text">{asset.text}</pre>}
        </div>
      )}

      <div className="tiles">
        <Tile label="Lessons in play" value={String(k.lessonsInPlay)} sub={`applied ${k.lessonsApplied}× in later sessions`} />
        <Tile
          label="Corrections per session"
          value={corr.current === null ? '–' : String(corr.current)}
          sub={corr.previous === null ? 'last 4 weeks' : `vs ${corr.previous} the 4 weeks before`}
          delta={corr.current !== null && corr.previous !== null ? pct(corr.current, corr.previous) : null}
          lowerIsBetter
        />
        <Tile
          label="Friction per session"
          value={fric.current === null ? '–' : String(fric.current)}
          sub={fric.previous === null ? 'last 4 weeks' : `vs ${fric.previous} the 4 weeks before`}
          delta={fric.current !== null && fric.previous !== null ? pct(fric.current, fric.previous) : null}
          lowerIsBetter
        />
        <Tile
          label="Recommendations"
          value={`${f.approved}/${f.proposed}`}
          sub={`approved · ${f.done} done · ${f.useful} useful${f.incorrect ? ` · ${f.incorrect} incorrect` : ''}`}
        />
      </div>

      <div className="grid2">
        <div className="card chart">
          <h3>Friction per week <span className="muted">· by root cause</span></h3>
          <StackedBars labels={labels} series={series} values={causeValues} format={fmtWeek} />
        </div>
        <div className="card chart">
          <h3>Corrections per session <span className="muted">· per week</span></h3>
          <Line labels={labels} values={perSession((w) => w.corrections)} color="var(--series-2)" format={fmtWeek} />
        </div>
      </div>

      <div className="grid2">
        <div className="card">
          <h3>Most frequent friction <span className="muted">· last 4 weeks</span></h3>
          {d.topFriction.length === 0 && <p className="muted">No friction recorded.</p>}
          <ul className="bars">
            {d.topFriction.map((t) => {
              const max = d.topFriction[0].count;
              const delta = t.previous === 0 ? null : pct(t.count, t.previous);
              return (
                <li key={t.category}>
                  <div className="bar-head">
                    <span>{t.category.replace(/-/g, ' ')} <span className="muted small">mostly {t.rootCause ?? '?'}</span></span>
                    <span className="mono">{t.count} {delta !== null && <span className={`delta small ${delta < 0 ? 'good' : delta > 0 ? 'bad' : ''}`}>{delta > 0 ? '▲' : delta < 0 ? '▼' : ''} {Math.abs(delta)}%</span>}{delta === null && t.previous === 0 && <span className="muted small"> new</span>}</span>
                  </div>
                  <div className="bar-track"><div className="bar-fill" style={{ width: `${(t.count / max) * 100}%` }} /></div>
                </li>
              );
            })}
          </ul>
        </div>
        <div className="card">
          <h3>Do the lessons help? <span className="muted">· /inner-compare votes</span></h3>
          {c.votes === 0 ? (
            <p className="muted">No comparisons yet. In Claude Code, <code>/inner-compare &lt;prompt&gt;</code> answers a prompt with and without your lessons; your vote lands here.</p>
          ) : (
            <>
              <div className="tile-value">{Math.round((c.lessons / c.votes) * 100)}%</div>
              <p className="muted">of {c.votes} vote{c.votes === 1 ? '' : 's'} preferred the answer written with the lessons · {c.baseline} preferred without · {c.same} about the same</p>
              <div className="bar-track split">
                <div className="bar-fill" style={{ width: `${(c.lessons / c.votes) * 100}%` }} />
                <div className="bar-fill same" style={{ width: `${(c.same / c.votes) * 100}%` }} />
              </div>
            </>
          )}
          <h3 className="mt">Recent sessions</h3>
          <ul className="recent">
            {o.recent.length === 0 && <li className="muted">None analyzed yet.</li>}
            {o.recent.map((r) => (
              <li key={r.sessionId}>
                <span className="mono muted">{r.startedAt.slice(5, 10)}</span> <a href={`#/session/${r.sessionId}`}>{r.title ?? r.task}</a>
                {!repo && <span className="muted"> {short(r.repository)}</span>}
                {r.pending > 0 && <span className="tag pending">{r.pending} to review</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <p className="muted small">Approve here or in Claude Code with /inner; both write to the same journal. Every captured session is listed under Settings.</p>
    </section>
  );
}
