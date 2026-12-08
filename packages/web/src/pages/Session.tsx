import { useEffect, useState } from 'react';
import { api, fmtDate, fmtTokens, type Event, type Finding, type JournalEntry, type Recommendation, type SessionDetail } from '../api';
import { RecommendationCard } from './RecommendationCard';

function EventView({ e }: { e: Event }) {
  const who = e.type === 'user_message' ? 'You' : e.type === 'assistant_message' ? 'Agent' : e.type === 'tool_call' ? `Tool ${e.toolName}` : e.type === 'tool_result' ? `Result${e.isError ? ' (error)' : ''}` : 'System';
  const text = e.type === 'tool_call' ? e.toolInput ?? '' : e.content;
  return (
    <div className={`event ${e.type} ${e.isError ? 'error' : ''}`}>
      <div className="who">{who} <span className="muted mono">{e.timestamp.slice(11, 19)}</span>{e.isSidechain && <span className="tag">subagent</span>}</div>
      <pre>{text.length > 3000 ? `${text.slice(0, 3000)}…` : text}</pre>
    </div>
  );
}

function Findings({ title, items, sessionId, onSave, focus }: { title: string; items: Finding[]; sessionId: string; onSave: (items: Finding[]) => void; focus: string | null }) {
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
  useEffect(() => {
    if (!focus) return;
    const i = items.findIndex((it) => it.evidence.includes(focus));
    if (i >= 0) void toggle(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  return (
    <div className="findings">
      <h3>{title}</h3>
      {items.length === 0 && <p className="muted">(none)</p>}
      <ul>
        {items.map((f, i) => (
          <li key={i}>
            {editing === i ? (
              <div className="edit">
                <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} />
                <button onClick={() => { onSave(items.map((it, j) => (j === i ? { ...it, text: draft } : it))); setEditing(null); }}>Save</button>
                <button className="ghost" onClick={() => setEditing(null)}>Cancel</button>
                <button className="ghost danger" onClick={() => { onSave(items.filter((_, j) => j !== i)); setEditing(null); }}>Remove</button>
              </div>
            ) : (
              <>
                <span>{f.text}</span>{' '}
                <button className="link" onClick={() => toggle(i)} disabled={!f.evidence.length}>
                  {f.evidence.length ? `${open === i ? 'hide' : 'show'} evidence (${f.evidence.length})` : 'no evidence'}
                </button>{' '}
                <button className="link" onClick={() => { setEditing(i); setDraft(f.text); }}>edit</button>
              </>
            )}
            {open === i && <div className="evidence">{(events[i] ?? []).map((e) => <EventView key={e.id} e={e} />)}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SessionPage({ id }: { id: string }) {
  const [sid, focus] = id.split('/');
  const [d, setD] = useState<SessionDetail | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [all, setAll] = useState<Event[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [requestingAnalysis, setRequestingAnalysis] = useState(false);
  const load = () => api.session(sid).then(setD).catch((e) => setErr(String(e)));
  useEffect(() => {
    setAnalysisError(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid]);
  useEffect(() => {
    if (!d || (d.session.status === 'analyzed' && d.analysis?.status !== 'pending' && d.analysis?.status !== 'running')) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sid, d?.session.status, d?.analysis?.status]);

  if (err) return <p className="error">{err}</p>;
  if (!d) return <p className="muted">Loading…</p>;
  const { session, signals: s, journal } = d;
  const entry = journal?.entry ?? null;

  const save = (patch: Partial<JournalEntry>) => entry && api.updateJournal(entry.id, patch).then(load);
  const setRec = (r: Recommendation) => setD((x) => x && x.journal ? { ...x, journal: { ...x.journal, recommendations: x.journal.recommendations.map((o) => (o.id === r.id ? r : o)) } } : x);

  return (
    <section>
      <div className="toolbar">
        <a href="#/">← Sessions</a>
        <span className="grow" />
        <button disabled={requestingAnalysis || d.analysis?.status === 'pending' || d.analysis?.status === 'running'} onClick={() => {
          const reviewed = journal && (journal.entry.editedByUser || journal.recommendations.some((r) => r.approval !== 'pending'));
          if (reviewed && !confirm('Re-analyze rewrites the parts of this entry you did not edit. Your text edits are kept, and approvals carry over to recommendations with the same action. Continue?')) return;
          setAnalysisError(null); setRequestingAnalysis(true);
          api.analyze(sid).then(load).catch((e: Error) => setAnalysisError(e.message)).finally(() => setRequestingAnalysis(false));
        }}>{journal ? 'Re-analyze' : 'Analyze'}</button>
        <button className="danger" onClick={() => { if (confirm('Delete this session and its journal? This cannot be undone.')) api.deleteSession(sid).then(() => (location.hash = '#/')); }}>Delete</button>
      </div>
      {analysisError && <p className="error" role="alert">{analysisError} <a href="#/settings">Open Settings</a></p>}
      {d.analysis?.status === 'pending' && <p className="muted" role="status">Analysis queued. Results will appear when it completes.</p>}
      {d.analysis?.status === 'running' && <p className="muted" role="status">Analyzing this session…</p>}
      {d.analysis?.status === 'failed' && <p className="error" role="alert">Analysis failed: {d.analysis.error} Check <a href="#/settings">Settings</a>, then retry Analyze.</p>}
      <h2>{session.title ?? session.id}</h2>
      <p className="muted">
        {fmtDate(session.startedAt)} · {s.durationMinutes} min · {session.repository?.split('/').pop()} {session.gitBranch && `@ ${session.gitBranch}`} · {session.agent} {session.model && `· ${session.model}`}
      </p>
      <div className="signals">
        <span>{s.userTurns} turns</span><span>{s.toolCalls} tool calls</span><span>{s.toolErrors} errors</span><span>{s.rejectedToolCalls} rejected</span>
        <span>{s.userCorrections} corrections</span><span>{s.filesChanged.length} files</span><span>tests {s.testsRun} ({s.testsFailed} failed)</span>
        <span>{s.tokenUsageKnown ? `${fmtTokens(s.tokensIn)} in / ${fmtTokens(s.tokensOut)} out (reported)` : 'token usage unknown'}</span>{s.usedPlanMode && <span>planning</span>}{s.subagents > 0 && <span>{s.subagents} subagents</span>}
      </div>

      {!entry && (
        <div className="card">
          <p>No journal entry. {session.status === 'captured' ? 'Use Analyze to queue a journal entry (requires analysis consent in Settings).' : 'The session was analyzed and judged trivial (no edits, errors or corrections), so no entry was written.'}</p>
        </div>
      )}
      {entry && (
        <div className="card journal">
          <EditableLine label="Task" value={entry.task} onSave={(v) => save({ task: v })} />
          <Findings title="What went well" items={entry.successes} sessionId={sid} onSave={(v) => save({ successes: v })} focus={focus ?? null} />
          <Findings title="What caused friction" items={entry.friction} sessionId={sid} onSave={(v) => save({ friction: v })} focus={focus ?? null} />
          <Findings title="What could improve" items={entry.improvements} sessionId={sid} onSave={(v) => save({ improvements: v })} focus={focus ?? null} />
          <EditableLine label="Lesson worth keeping" value={entry.learning} onSave={(v) => save({ learning: v })} />
          <EditableLine label="Suggested action" value={entry.suggestedAction ?? ''} onSave={(v) => save({ suggestedAction: v || null })} />
          {entry.editedByUser && <p className="muted">Edited by you.</p>}
          <h3>Recommendations</h3>
          {journal!.recommendations.length === 0 && <p className="muted">(none)</p>}
          {journal!.recommendations.map((r) => <RecommendationCard key={r.id} rec={r} onChange={setRec} />)}
          {journal!.observations.length > 0 && (
            <details>
              <summary>Observations ({journal!.observations.length})</summary>
              <ul>
                {journal!.observations.map((o) => (
                  <li key={o.id}><span className="tag">{o.category}</span> <span className="muted">{o.suspectedRootCause ?? '?'} · {Math.round(o.confidence * 100)}%</span> {o.description}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      <div className="card">
        <button className="link" onClick={async () => { if (!showAll && all.length === 0) setAll(await api.events(sid)); setShowAll(!showAll); }}>
          {showAll ? 'Hide conversation' : 'Show full conversation'}
        </button>
        {showAll && <div className="conversation">{all.filter((e) => !e.isMeta).map((e) => <EventView key={e.id} e={e} />)}</div>}
      </div>
    </section>
  );
}

function EditableLine({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="editable">
      <h3>{label}</h3>
      {editing ? (
        <div className="edit">
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} />
          <button onClick={() => { onSave(draft); setEditing(false); }}>Save</button>
          <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      ) : (
        <p>{value || <span className="muted">(none)</span>} <button className="link" onClick={() => setEditing(true)}>edit</button></p>
      )}
    </div>
  );
}
