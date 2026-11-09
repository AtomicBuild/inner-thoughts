import { useEffect, useState, type ReactNode } from 'react';
import { api, fmtDate, fmtTokens, type Event, type Finding, type JournalEntry, type Recommendation, type SessionDetail } from '../api';
import { ASSET_DESTINATIONS, RecommendationsIntro } from './Recommendations';
import { BackArrowIcon, RefreshIcon, DisclosureChevronIcon } from '../icons';

function withEvidenceRefs(text: string): ReactNode[] {
  return text.split(/\[([e0-9,\s]+)\]/g).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="evidence-ref">
        {part
          .split(',')
          .map((s) => s.trim())
          .join(' ')}
      </span>
    ) : (
      part
    ),
  );
}

function EventView({ e }: { e: Event }) {
  const who = e.type === 'user_message' ? 'You' : e.type === 'assistant_message' ? 'Agent' : e.type === 'tool_call' ? `Tool ${e.toolName}` : e.type === 'tool_result' ? `Result${e.isError ? ' (error)' : ''}` : 'System';
  const text = e.type === 'tool_call' ? e.toolInput ?? '' : e.content;
  return (
    <div className={`event ${e.type} ${e.isError ? 'error' : ''}`}>
      <div className="who">
        {who} <span className="muted mono">{e.timestamp.slice(11, 19)}</span>
        {e.isSidechain && <span className="tag-pill">subagent</span>}
      </div>
      <pre>{text.length > 3000 ? `${text.slice(0, 3000)}…` : text}</pre>
    </div>
  );
}

function EditableBlock({ value, onSave, render }: { value: string; onSave: (v: string) => void; render: (value: ReactNode, editBtn: ReactNode) => ReactNode }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  if (editing) {
    return (
      <div className="edit">
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} />
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            onSave(draft);
            setEditing(false);
          }}
        >
          Save
        </button>
        <button type="button" className="btn-ghost subtle" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </div>
    );
  }
  const editBtn = (
    <button type="button" className="btn-ghost subtle" onClick={() => setEditing(true)}>
      Edit
    </button>
  );
  return <>{render(value || <span className="muted">(none)</span>, editBtn)}</>;
}

// "Lesson worth keeping" hero: the lesson itself can become a personal-guideline
// snippet, built client-side from data already on the page (same format
// @inner-thoughts/analysis/assets.ts uses for personal_guideline) — no server
// round-trip, consistent with "nothing is written automatically".
function LessonHero({ entry, session, onSave }: { entry: JournalEntry; session: SessionDetail['session']; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.learning);
  useEffect(() => setDraft(entry.learning), [entry.learning]);
  const [keep, setKeep] = useState(false);

  const snippetText = () => {
    const date = session.startedAt.slice(0, 10);
    const provenance = `<!-- source: Inner Thoughts · session ${session.id.slice(0, 8)} (${date})${session.title ? ` · ${session.title}` : ''} -->`;
    return `${provenance}\n- ${entry.learning}\n`;
  };

  if (editing) {
    return (
      <div className="lesson-col">
        <h2 className="section-label">Lesson worth keeping</h2>
        <div className="edit">
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={4} />
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              onSave(draft);
              setEditing(false);
            }}
          >
            Save
          </button>
          <button type="button" className="btn-ghost subtle" onClick={() => setEditing(false)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="lesson-col">
      <h2 className="section-label">Lesson worth keeping</h2>
      <p className="lesson hero">{entry.learning}</p>
      <div className="lesson-actions">
        <button type="button" className="btn-primary" onClick={() => setKeep((v) => !v)}>
          <span aria-hidden="true">+</span>
          <span>{keep ? 'Hide' : 'Keep in my guidelines'}</span>
        </button>
        <button type="button" className="btn-secondary" onClick={() => setEditing(true)}>
          Edit lesson
        </button>
        <span className="muted" style={{ fontSize: 12 }}>
          Becomes a line in your personal guidelines file — nothing is written automatically.
        </span>
      </div>
      {keep && (
        <div className="asset-box">
          <div className="note">
            Copy into <b>my-prompting-guidelines.md</b>. Nothing is written to your repository automatically.
          </div>
          <pre>{snippetText()}</pre>
          <button type="button" className="btn-secondary" onClick={() => navigator.clipboard.writeText(snippetText())}>
            Copy
          </button>
        </div>
      )}
    </div>
  );
}

function FindingsCard({ title, color, items, sessionId, onSave }: { title: string; color: string; items: Finding[]; sessionId: string; onSave: (items: Finding[]) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const [events, setEvents] = useState<Record<number, Event[]>>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');

  const toggle = async (i: number) => {
    if (open === i) return setOpen(null);
    setOpen(i);
    if (!events[i] && items[i].evidence.length) {
      const ev = await api.events(sessionId, items[i].evidence);
      setEvents((m) => ({ ...m, [i]: ev }));
    }
  };

  return (
    <div className="findings-card">
      <h2 className={color}>
        <span>{title}</span>
        <span className="count">{items.length}</span>
      </h2>
      {items.length === 0 && <p className="muted">(none)</p>}
      <ul>
        {items.map((f, i) => (
          <li key={i}>
            {editing === i ? (
              <div className="edit">
                <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      onSave(items.map((it, j) => (j === i ? { ...it, text: draft } : it)));
                      setEditing(null);
                    }}
                  >
                    Save
                  </button>
                  <button type="button" className="btn-ghost subtle" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-destructive"
                    onClick={() => {
                      onSave(items.filter((_, j) => j !== i));
                      setEditing(null);
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p>{withEvidenceRefs(f.text)}</p>
                <div className="finding-foot">
                  {f.evidence.length > 0 && (
                    <button type="button" className="evidence-toggle" onClick={() => toggle(i)}>
                      {open === i ? 'Hide' : 'Evidence'} ({f.evidence.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-ghost subtle"
                    onClick={() => {
                      setEditing(i);
                      setDraft(f.text);
                    }}
                  >
                    Edit
                  </button>
                </div>
              </>
            )}
            {open === i && <div className="evidence">{(events[i] ?? []).map((e) => <EventView key={e.id} e={e} />)}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NextTimeRow({ rec, onChange }: { rec: Recommendation; onChange: (r: Recommendation) => void }) {
  const [asset, setAsset] = useState<{ filename: string; text: string } | null>(null);
  const set = (patch: { approval?: string; feedback?: string | null }) => api.updateRecommendation(rec.id, patch).then(onChange);
  const fb = (v: 'useful' | 'incorrect' | 'completed') => set({ feedback: rec.feedback === v ? null : v });
  const destination = ASSET_DESTINATIONS[rec.assetType] ?? 'your project';
  const label = rec.assetType.replace('_', ' ');
  return (
    <div className="next-time-row">
      <div className="text-col">
        <span>{rec.proposedAction}</span>
        <span className="caption">
          {label[0].toUpperCase() + label.slice(1)} · {destination}
        </span>
        {asset && (
          <div className="asset-box" style={{ marginTop: 8 }}>
            <pre>{asset.text}</pre>
            <button type="button" className="btn-secondary" onClick={() => navigator.clipboard.writeText(asset.text)}>
              Copy
            </button>
          </div>
        )}
      </div>
      <div className="row-actions">
        {rec.approval === 'pending' && (
          <>
            <button type="button" className="btn-primary sm" onClick={() => set({ approval: 'approved' })}>
              Approve
            </button>
            <button type="button" className="btn-secondary sm" onClick={() => set({ approval: 'rejected' })}>
              Reject
            </button>
          </>
        )}
        {rec.approval === 'approved' && (
          <>
            <span className="tag-pill" style={{ color: 'var(--success)' }}>
              approved
            </span>
            <button type="button" className="btn-secondary sm" onClick={async () => setAsset(asset ? null : await api.asset(rec.id))}>
              {asset ? 'Hide' : 'Generate'}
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
        <div className="chip-row">
          {(['useful', 'incorrect', 'completed'] as const).map((v) => (
            <button key={v} type="button" className={`chip ${rec.feedback === v ? 'on' : ''}`} onClick={() => fb(v)}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SessionPage({ id }: { id: string }) {
  const [sid] = id.split('/');
  const [d, setD] = useState<SessionDetail | null>(null);
  const [all, setAll] = useState<Event[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [obsOpen, setObsOpen] = useState(false);
  const [convoOpen, setConvoOpen] = useState(false);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);
  const load = () => api.session(sid).then(setD).catch((e) => setErr(String(e)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);
  useEffect(() => {
    if (!d || d.session.status === 'analyzed') return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.session.status]);

  if (err) return <p className="error">{err}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const { session, signals: s, journal } = d;
  const entry = journal?.entry ?? null;

  const save = (patch: Partial<JournalEntry>) => entry && api.updateJournal(entry.id, patch).then(load);
  const setRec = (r: Recommendation) => setD((x) => (x && x.journal ? { ...x, journal: { ...x.journal, recommendations: x.journal.recommendations.map((o) => (o.id === r.id ? r : o)) } } : x));
  const openConversation = async () => {
    if (!convoOpen && all.length === 0) setAll(await api.events(sid));
    setConvoOpen((v) => !v);
  };

  const repo = session.repository?.split('/').pop();

  return (
    <main className="detail">
      <div className="detail-top">
        <a href="#/" className="back-link">
          <BackArrowIcon />
          <span>Sessions</span>
        </a>
        <div className="detail-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={() =>
              api.analyze(sid).then((r) => {
                setNotice(r.consentRequired ? 'Queued, but analysis is off — it will sit until you enable consent in Settings.' : null);
                return load();
              })
            }
          >
            <RefreshIcon />
            <span>{journal ? 'Re-analyze' : 'Analyze'}</span>
          </button>
          <button
            type="button"
            className="btn-destructive"
            onClick={() => {
              if (confirm('Delete this session and its journal? This cannot be undone.')) api.deleteSession(sid).then(() => (location.hash = '#/'));
            }}
          >
            Delete
          </button>
        </div>
      </div>

      {!entry && (
        <>
          <div className="detail-head">
            <h1 className="detail-title">{session.title ?? session.id}</h1>
            <div className="detail-meta">
              <span>
                {fmtDate(session.startedAt)} · {s.durationMinutes} min
              </span>
              <span>
                <span className="repo">{repo}</span>
                {session.gitBranch && ` @ ${session.gitBranch}`}
              </span>
              <span>
                {session.agent} {session.model && `· ${session.model}`}
              </span>
            </div>
          </div>
          <div className="card">
            <p>
              No journal entry.{' '}
              {session.status === 'captured' ? (
                <>
                  It is queued for analysis — <a href="#/settings">turn on consent in Settings</a> to generate one.
                </>
              ) : (
                'The session was analyzed and judged trivial (no edits, errors or corrections), so no entry was written.'
              )}
            </p>
          </div>
        </>
      )}

      {entry && (
        <>
          <section className="detail-hero">
            <LessonHero entry={entry} session={session} onSave={(v) => save({ learning: v })} />
            <div className="meta-col">
              <h1>{session.title ?? session.id}</h1>
              <EditableBlock value={entry.task} onSave={(v) => save({ task: v })} render={(v, editBtn) => <p className="task-line">{v} {editBtn}</p>} />
              <dl className="meta-dl">
                <dt>when</dt>
                <dd>
                  {fmtDate(session.startedAt)} · {s.durationMinutes} min
                </dd>
                <dt>where</dt>
                <dd>
                  {repo}
                  {session.gitBranch && ` @ ${session.gitBranch}`}
                </dd>
                <dt>with</dt>
                <dd>
                  {session.agent} {session.model && `· ${session.model}`}
                </dd>
                <dt>size</dt>
                <dd>
                  {s.userTurns} turns · {s.toolCalls} tools · <span className={s.toolErrors === 0 ? 'zero' : 'warn'}>{s.toolErrors} errors</span> ·{' '}
                  {s.rejectedToolCalls} rejected · {s.userCorrections} corrections · {s.filesChanged.length} files · tests {s.testsRun} ({s.testsFailed}{' '}
                  failed) · {fmtTokens(s.tokensIn)} in · {fmtTokens(s.tokensOut)} out
                  {s.usedPlanMode && ' · plan mode'}
                  {s.subagents > 0 && ` · ${s.subagents} subagents`}
                </dd>
              </dl>
              {entry.editedByUser && <p className="muted" style={{ fontSize: 12, margin: 0 }}>Edited by you.</p>}
            </div>
          </section>

          <section className="findings-grid">
            <FindingsCard title="What went well" color="success" items={entry.successes} sessionId={sid} onSave={(v) => save({ successes: v })} />
            <FindingsCard title="What caused friction" color="warning" items={entry.friction} sessionId={sid} onSave={(v) => save({ friction: v })} />
            <FindingsCard title="What could improve" color="accent" items={entry.improvements} sessionId={sid} onSave={(v) => save({ improvements: v })} />
          </section>

          <section className="finding-section suggested-section">
            <h2 className="section-label">Suggested action</h2>
            <EditableBlock value={entry.suggestedAction ?? ''} onSave={(v) => save({ suggestedAction: v || null })} render={(v, editBtn) => <p>{v} {editBtn}</p>} />
          </section>

          <section className="next-time">
            <div className="next-time-head">
              <h2 className="section-label">
                Next time <span className="count">{journal!.recommendations.length} suggestions</span>
              </h2>
              <span className="muted" style={{ fontSize: 12 }}>
                Approve copies text for your project; nothing is written automatically.
              </span>
            </div>
            <RecommendationsIntro show={journal!.recommendations.length > 0} />
            {journal!.recommendations.length === 0 ? (
              <p className="muted">(none)</p>
            ) : (
              <div className="next-time-list">
                {journal!.recommendations.map((r) => (
                  <NextTimeRow key={r.id} rec={r} onChange={setRec} />
                ))}
              </div>
            )}
          </section>

          <section className="detail-footer">
            <button type="button" className="inline-disclosure" aria-expanded={obsOpen} onClick={() => setObsOpen((v) => !v)}>
              <DisclosureChevronIcon />
              <span>
                Observations <span className="muted">{journal!.observations.length}</span>
              </span>
            </button>
            <button type="button" className="inline-disclosure" aria-expanded={convoOpen} onClick={openConversation}>
              <DisclosureChevronIcon />
              <span>
                Full conversation <span className="muted">{s.userTurns} turns</span>
              </span>
            </button>
            {session.model && <span className="footer-meta">Analyzed by {session.model}</span>}
          </section>

          {obsOpen && (
            <div className="disclosure-body">
              {journal!.observations.length === 0 ? (
                <p className="muted">(none)</p>
              ) : (
                <ul className="finding-list">
                  {journal!.observations.map((o) => (
                    <li key={o.id}>
                      <p>
                        <span className="tag-pill">{o.category}</span>{' '}
                        <span className="muted">
                          {o.suspectedRootCause ?? '?'} · {Math.round(o.confidence * 100)}%
                        </span>{' '}
                        {o.description}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {convoOpen && (
            <div className="disclosure-body conversation">{all.filter((e) => !e.isMeta).map((e) => <EventView key={e.id} e={e} />)}</div>
          )}
        </>
      )}

      {notice && (
        <div className="toast">
          {notice} <a href="#/settings">Settings</a>
        </div>
      )}
    </main>
  );
}
