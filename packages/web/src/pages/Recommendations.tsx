import { useEffect, useState } from 'react';
import { api, fmtDate, type Recommendation } from '../api';
import { InfoIcon } from '../icons';

// Mirrors the filenames in @inner-thoughts/analysis/assets.ts, kept local since
// the web bundle only needs the label, not the asset-generation logic.
export const ASSET_DESTINATIONS: Record<string, string> = {
  project_rule: 'CLAUDE.md or AGENTS.md',
  checklist: 'a checklist file',
  skill: 'SKILL.md',
  team_learning: 'a shared team doc',
  personal_guideline: 'your personal guidelines file',
};

function InfoTip({ text }: { text: string }) {
  return (
    <span className="infotip">
      <button type="button" className="help-dot" aria-label="Why this recommendation">
        ?
      </button>
      <span className="infotip-bubble" role="tooltip">
        {text}
      </span>
    </span>
  );
}

export function RecommendationCard({ rec, onChange }: { rec: Recommendation; onChange: (r: Recommendation) => void }) {
  const [asset, setAsset] = useState<{ filename: string; text: string } | null>(null);
  const set = (patch: { approval?: string; feedback?: string | null }) => api.updateRecommendation(rec.id, patch).then(onChange);
  const fb = (v: 'useful' | 'incorrect' | 'completed') => set({ feedback: rec.feedback === v ? null : v });
  const destination = ASSET_DESTINATIONS[rec.assetType] ?? 'your project';
  return (
    <div className={`rec-card ${rec.approval}`}>
      <div className="rec-top">
        <div className="rec-tag">
          <span className="tag-pill">{rec.assetType.replace('_', ' ')}</span>
          <InfoTip text={`Approve prepares this as copy-paste text for ${destination} — nothing is written to your repository automatically. Reject dismisses it. Both can be undone.`} />
        </div>
        <p className="rec-text">{rec.proposedAction}</p>
      </div>
      <div className="rec-actions">
        {rec.approval === 'pending' && (
          <>
            <button type="button" className="btn-primary" onClick={() => set({ approval: 'approved' })}>
              Approve
            </button>
            <button type="button" className="btn-secondary" onClick={() => set({ approval: 'rejected' })}>
              Reject
            </button>
            <span className="hint">→ text for {destination}</span>
          </>
        )}
        {rec.approval === 'approved' && (
          <>
            <span className="tag-pill" style={{ color: 'var(--success)', borderColor: 'color-mix(in srgb, var(--success) 45%, var(--border))' }}>
              approved
            </span>
            <button type="button" className="btn-secondary" onClick={async () => setAsset(asset ? null : await api.asset(rec.id))}>
              {asset ? 'Hide asset' : 'Generate asset'}
            </button>
            <button type="button" className="btn-ghost subtle" onClick={() => set({ approval: 'pending' })}>
              Undo
            </button>
          </>
        )}
        {rec.approval === 'rejected' && (
          <>
            <span className="tag-pill">rejected</span>
            <button type="button" className="btn-ghost subtle" onClick={() => set({ approval: 'pending' })}>
              Undo
            </button>
          </>
        )}
        <div className="feedback">
          <span>Feedback</span>
          {(['useful', 'incorrect', 'completed'] as const).map((v) => (
            <button key={v} type="button" className={`chip ${rec.feedback === v ? 'on' : ''}`} onClick={() => fb(v)}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>
      {asset && (
        <div className="asset-box">
          <div className="note">
            Copy into <b>{asset.filename}</b>. Nothing is written to your repository automatically.
          </div>
          <pre>{asset.text}</pre>
          <button type="button" className="btn-secondary" onClick={() => navigator.clipboard.writeText(asset.text)}>
            Copy
          </button>
        </div>
      )}
    </div>
  );
}

const REC_INTRO_KEY = 'it-dismissed-rec-intro';

function readIntroDismissed(): boolean {
  try {
    return localStorage.getItem(REC_INTRO_KEY) === '1';
  } catch {
    return false; // private browsing or blocked storage: show the intro every time, harmless
  }
}

// Shown once, wherever a recommendation first appears (the Recommendations list
// or a session's journal) — whichever the developer sees first.
export function RecommendationsIntro({ show }: { show: boolean }) {
  const [dismissed, setDismissed] = useState(readIntroDismissed);
  if (dismissed || !show) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(REC_INTRO_KEY, '1');
    } catch {
      // private browsing or blocked storage: dismissal just won't persist across reloads
    }
  };
  return (
    <div className="intro-banner">
      <InfoIcon color="var(--accent)" />
      <span>
        <b>Approve</b> turns a suggestion into copy-paste text for your project (CLAUDE.md, SKILL.md, a checklist file) — nothing is written
        automatically. <b>Reject</b> dismisses it. Hover the <b>?</b> on any item for the full explanation.
      </span>
      <button type="button" className="btn-secondary" onClick={dismiss}>
        Got it
      </button>
    </div>
  );
}

export function Recommendations() {
  const [rows, setRows] = useState<Array<Recommendation & { sessionId: string; title: string | null; startedAt: string; repository: string | null }>>([]);
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  useEffect(() => {
    api.recommendations().then(setRows);
  }, []);
  const shown = rows.filter((r) => filter === 'all' || r.approval === filter);
  const groups: Array<{ sessionId: string; title: string | null; startedAt: string; repository: string | null; items: typeof shown }> = [];
  for (const r of shown) {
    const last = groups[groups.length - 1];
    if (last && last.sessionId === r.sessionId) last.items.push(r);
    else groups.push({ sessionId: r.sessionId, title: r.title, startedAt: r.startedAt, repository: r.repository, items: [r] });
  }
  const short = (p: string | null) => p?.split('/').pop() ?? '';
  const counts = (['all', 'pending', 'approved', 'rejected'] as const).map((f) => [f, f === 'all' ? rows.length : rows.filter((r) => r.approval === f).length] as const);

  return (
    <main>
      <div className="page-header">
        <div className="titles">
          <h1>Recommendations</h1>
          <p>{rows.filter((r) => r.approval === 'pending').length} pending your review · nothing is written to your repositories automatically</p>
        </div>
        <div className="segmented" role="group" aria-label="Filter by status">
          {counts.map(([key, count]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {key[0].toUpperCase() + key.slice(1)} <span className="count">{count}</span>
            </button>
          ))}
        </div>
      </div>

      <RecommendationsIntro show={rows.length > 0} />

      {shown.length === 0 && <p className="muted">No recommendations yet.</p>}
      {groups.map((g) => (
        <section key={g.sessionId} className="rec-group">
          <div className="rec-group-head">
            <a href={`#/session/${g.sessionId}`}>{g.title ?? g.sessionId.slice(0, 8)}</a>
            <span className="meta mono">
              {fmtDate(g.startedAt)} · {short(g.repository)}
            </span>
          </div>
          {g.items.map((r) => (
            <RecommendationCard key={r.id} rec={r} onChange={(n) => setRows((rs) => rs.map((x) => (x.id === n.id ? { ...x, ...n } : x)))} />
          ))}
        </section>
      ))}
    </main>
  );
}
