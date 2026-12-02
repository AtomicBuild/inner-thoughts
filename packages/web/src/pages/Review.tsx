import { useEffect, useState } from 'react';
import { api, type Recommendation } from '../api';
import { RepoSelect, short, useRepo } from './repo';

// Review: every recommendation that needs (or got) a decision, as one list.
// Tabs split pending / approved / rejected so a decision can be revisited or
// undone. Numbers and charts live on the Dashboard. Same journal as /inner.
type Approval = Recommendation['approval'];
type Item = Recommendation & { sessionId: string; title: string | null; startedAt: string; repository: string | null; learning: string };

const typeLabel = (t: string) => t.replace(/_/g, ' ');
const TABS: Array<[Approval, string]> = [['pending', 'To review'], ['approved', 'Approved'], ['rejected', 'Rejected']];
const EMPTY: Record<Approval, string> = {
  pending: 'All caught up. New recommendations show up here after a session is analyzed.',
  approved: 'Nothing approved yet.',
  rejected: 'Nothing rejected.',
};

export function Review() {
  const [repo, pickRepo] = useRepo();
  const [items, setItems] = useState<Item[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<Approval>('pending');
  const [open, setOpen] = useState<string | null>(null);
  const [asset, setAsset] = useState<{ id: string; filename: string; text: string } | null>(null);

  useEffect(() => {
    Promise.all([api.recommendations(), api.sessions(), api.journal()])
      .then(([recs, sessions, journal]) => {
        const repoOf = new Map(sessions.map((s) => [s.id, s.repository]));
        const learningOf = new Map(journal.map((j) => [j.sessionId, j.learning]));
        setItems(recs.map((r) => ({ ...r, repository: repoOf.get(r.sessionId) ?? null, learning: learningOf.get(r.sessionId) ?? '' })));
      })
      .catch((e: Error) => setErr(e.message));
  }, []);

  if (err) return <p className="error" role="alert">{err}</p>;
  if (!items) return <p className="muted">Loading…</p>;

  const repositories = [...new Set(items.map((i) => i.repository).filter((r): r is string => !!r))].sort();
  const inRepo = items.filter((i) => !repo || i.repository === repo);
  const count = (a: Approval) => inRepo.filter((i) => i.approval === a).length;
  const shown = inRepo.filter((i) => i.approval === tab);

  const decide = async (item: Item, approval: Approval) => {
    setItems((all) => all && all.map((i) => (i.id === item.id ? { ...i, approval } : i)));
    if (open === item.id) setOpen(null);
    try {
      await api.updateRecommendation(item.id, { approval });
    } catch (e) {
      setItems((all) => all && all.map((i) => (i.id === item.id ? { ...i, approval: item.approval } : i)));
      setErr((e as Error).message);
    }
  };
  const copyRule = async (item: Item) => {
    const a = await api.asset(item.id);
    setAsset({ id: item.id, ...a });
    setOpen(item.id);
    await navigator.clipboard.writeText(a.text).catch(() => undefined);
  };

  return (
    <section className="review-page">
      <div className="page-head">
        <div>
          <h2>Review</h2>
          <p className="muted">Approve what the agent should keep doing. Approved items become lessons.</p>
        </div>
        <span className="grow" />
        <RepoSelect value={repo} onChange={pickRepo} repositories={repositories} />
      </div>

      <div className="tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => { setTab(key); setOpen(null); }}>
            {label} <span className="count">{count(key)}</span>
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="muted empty-list">{EMPTY[tab]}</p>
      ) : (
        <ul className="rec-list">
          {shown.map((item) => {
            const expanded = open === item.id;
            return (
              <li key={item.id} className={expanded ? 'open' : ''}>
                <div className="rec-main">
                  <button className="rec-body" onClick={() => setOpen(expanded ? null : item.id)} aria-expanded={expanded}>
                    <span className="tag">{typeLabel(item.assetType)}</span>
                    <span className="rec-text">{item.proposedAction}</span>
                  </button>
                  <div className="rec-actions">
                    {item.approval === 'pending' && <>
                      <button onClick={() => decide(item, 'approved')}>Approve</button>
                      <button className="ghost" onClick={() => decide(item, 'rejected')}>Reject</button>
                    </>}
                    {item.approval === 'approved' && <>
                      <button className="ghost" onClick={() => copyRule(item)}>{asset?.id === item.id ? 'Copied' : 'Copy rule'}</button>
                      <button className="link" onClick={() => decide(item, 'pending')}>Undo</button>
                    </>}
                    {item.approval === 'rejected' && <button className="link" onClick={() => decide(item, 'pending')}>Undo</button>}
                  </div>
                </div>
                <div className="rec-meta muted small">
                  <a href={`#/session/${item.sessionId}`}>{item.title ?? `session ${item.sessionId.slice(0, 8)}`}</a>
                  {!repo && item.repository && <span> · {short(item.repository)}</span>}
                  <span> · {item.startedAt.slice(0, 10)}</span>
                </div>
                {expanded && (
                  <div className="rec-detail">
                    {item.learning && <p><span className="muted small">Why: </span>{item.learning}</p>}
                    {asset?.id === item.id && (
                      <>
                        <p className="muted small">Copied. Paste into <b>{asset.filename}</b>.</p>
                        <pre className="asset-text">{asset.text}</pre>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
