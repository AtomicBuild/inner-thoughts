import { useEffect, useState } from 'react';
import { api, type Dashboard as DashboardData } from '../api';
import { WeekBars } from './Charts';
import { RepoSelect, useRepo } from './repo';

// The Dashboard answers one question: is the agent getting better? Two trends
// first (lower is better), then what is causing friction, then whether the
// lessons are paying off. Reviewing happens on the Review page.
const pct = (a: number, b: number) => (b === 0 ? 0 : Math.round(((a - b) / b) * 100));
const weekLabel = (iso: string) => iso.slice(5).replace('-', '/');
const round1 = (v: number) => Math.round(v * 10) / 10;

function Change({ current, previous }: { current: number | null; previous: number | null }) {
  if (current === null) return <span className="muted">No analyzed sessions in the last 4 weeks.</span>;
  if (previous === null || previous === 0) return <span className="muted">Last 4 weeks. Not enough history to compare yet.</span>;
  const d = pct(current, previous);
  if (d === 0) return <span className="muted">Same as the 4 weeks before ({previous}).</span>;
  return (
    <span className="muted">
      <b className={d < 0 ? 'good' : 'bad'}>{d < 0 ? 'Down' : 'Up'} {Math.abs(d)}%</b> from {previous} in the 4 weeks before.
    </span>
  );
}

function Trend({ title, hint, metric, labels, values, format, unit }: {
  title: string; hint: string; metric: { current: number | null; previous: number | null };
  labels: string[]; values: Array<number | null>; format: (i: number) => string; unit: string;
}) {
  return (
    <div className="card trend">
      <div className="trend-head">
        <h3>{title}</h3>
        <span className="muted small">lower is better</span>
      </div>
      <p className="muted small hint">{hint}</p>
      <div className="trend-value">{metric.current === null ? '–' : metric.current}</div>
      <p className="small"><Change {...metric} /></p>
      <WeekBars labels={labels} values={values} format={format} describe={(v) => `${v} ${unit}`} />
    </div>
  );
}

export function Dashboard() {
  const [repo, pickRepo] = useRepo();
  const [d, setD] = useState<DashboardData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.dashboard(repo).then((db) => { setD(db); setErr(null); }).catch((e) => setErr(String(e)));
  }, [repo]);

  if (err) return <p className="error">{err}</p>;
  if (!d) return <p className="muted">Loading…</p>;

  const k = d.kpis;
  const labels = d.weeks.map((w) => weekLabel(w.weekStart));
  const format = (i: number) => `Week of ${d.weeks[i].weekStart}`;
  const perSession = (pick: (w: DashboardData['weeks'][number]) => number) =>
    d.weeks.map((w) => (w.sessions === 0 ? null : round1(pick(w) / w.sessions)));

  // Root cause split over the same 4-week window as the friction list.
  const recent = d.weeks.slice(-4);
  const causes = (['agent', 'developer', 'environment'] as const).map((c) => ({ c, n: recent.reduce((a, w) => a + w.byCause[c], 0) }));
  const causeTotal = causes.reduce((a, x) => a + x.n, 0);
  const topMax = d.topFriction[0]?.count ?? 1;
  const f = d.funnel;
  const c = d.compare;

  return (
    <section className="dashboard">
      <div className="page-head">
        <div>
          <h2>Dashboard</h2>
          <p className="muted">{k.sessions} sessions captured · {k.analyzed} analyzed</p>
        </div>
        <span className="grow" />
        <RepoSelect value={repo} onChange={pickRepo} repositories={d.repositories} />
      </div>

      <h3 className="section">Is the agent getting better?</h3>
      <div className="grid2">
        <Trend
          title="Corrections per session"
          hint="How often you had to step in and correct the agent."
          metric={k.correctionsPerSession}
          labels={labels}
          values={perSession((w) => w.corrections)}
          format={format}
          unit="corrections per session"
        />
        <Trend
          title="Friction per session"
          hint="Moments that slowed a session down: errors, loops, missing context."
          metric={k.frictionPerSession}
          labels={labels}
          values={perSession((w) => w.friction)}
          format={format}
          unit="friction points per session"
        />
      </div>

      <h3 className="section">What slows things down <span className="muted">· last 4 weeks</span></h3>
      <div className="card">
        {d.topFriction.length === 0 ? (
          <p className="muted">No friction recorded.</p>
        ) : (
          <>
            {causeTotal > 0 && (
              <p className="causes small">
                <span className="muted">Mostly caused by</span>{' '}
                {causes.filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x, i) => (
                  <span key={x.c}>{i > 0 && <span className="muted"> · </span>}<b>{x.c}</b> {Math.round((x.n / causeTotal) * 100)}%</span>
                ))}
              </p>
            )}
            <ul className="bars">
              {d.topFriction.map((t) => {
                const delta = t.previous === 0 ? null : pct(t.count, t.previous);
                return (
                  <li key={t.category}>
                    <span className="bar-name">{t.category.replace(/-/g, ' ')}</span>
                    <div className="bar-track"><div className="bar-fill" style={{ width: `${(t.count / topMax) * 100}%` }} /></div>
                    <span className="bar-count mono">{t.count}</span>
                    <span className="bar-delta muted small">
                      {delta === null ? 'new' : delta === 0 ? 'same' : `${delta > 0 ? '+' : '−'}${Math.abs(delta)}%`}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      <h3 className="section">Are the lessons paying off?</h3>
      <div className="card stats">
        <div className="stat">
          <div className="stat-value">{k.lessonsInPlay}</div>
          <div className="stat-label">lessons in play</div>
          <div className="muted small">applied {k.lessonsApplied}× in later sessions</div>
        </div>
        <div className="stat">
          <div className="stat-value">{f.approved}<span className="muted"> / {f.proposed}</span></div>
          <div className="stat-label">recommendations approved</div>
          <div className="muted small">{f.done} done · {f.useful} marked useful{f.incorrect ? ` · ${f.incorrect} incorrect` : ''}</div>
        </div>
        <div className="stat">
          {c.votes === 0 ? (
            <>
              <div className="stat-value muted">–</div>
              <div className="stat-label">prefer answers with lessons</div>
              <div className="muted small">Run <code>/inner-compare &lt;prompt&gt;</code> in Claude Code to vote.</div>
            </>
          ) : (
            <>
              <div className="stat-value">{Math.round((c.lessons / c.votes) * 100)}%</div>
              <div className="stat-label">prefer answers with lessons</div>
              <div className="muted small">{c.lessons} of {c.votes} /inner-compare votes · {c.baseline} without · {c.same} tie</div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
