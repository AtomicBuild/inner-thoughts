import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import type { Event, JournalEntry, Observation, Recommendation, Session } from '@inner-thoughts/core';
import { MIGRATIONS } from './migrations.js';

export function defaultDataDir(): string {
  return process.env.INNER_THOUGHTS_HOME ?? path.join(os.homedir(), '.inner-thoughts');
}

export interface SessionSummary {
  id: string;
  title: string | null;
  repository: string | null;
  agent: string;
  model: string | null;
  startedAt: string;
  endedAt: string;
  status: string;
  userMessages: number;
  toolCalls: number;
  toolErrors: number;
  tokensIn: number;
  tokensOut: number;
  tokenUsageKnown: number;
}

export interface AnalyzerRun {
  stage: string;
  promptVersion: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number | null;
}

export interface AnalysisBundle {
  observations: Observation[];
  journal: JournalEntry | null;
  recommendations: Recommendation[];
  runs: AnalyzerRun[];
}

export interface JournalView {
  entry: JournalEntry;
  recommendations: Recommendation[];
  observations: Observation[];
}

// A recommendation with the lesson behind it, as the Claude Code mod injects it.
export interface Lesson {
  id: string;
  assetType: string;
  proposedAction: string;
  learning: string;
  approval: string;
  feedback: string | null;
  sessionId: string;
  title: string | null;
  repository: string | null;
  startedAt: string;
}

export interface JournalListItem {
  entryId: string;
  sessionId: string;
  title: string | null;
  repository: string | null;
  startedAt: string;
  task: string;
  learning: string;
}

export interface SearchHit {
  sessionId: string;
  title: string | null;
  startedAt: string;
  kind: 'event' | 'journal';
  eventId: string | null;
  snippet: string;
}

export interface Job {
  id: number;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export interface AnalysisJobStatus {
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  error: string | null;
}

export interface CategoryCount {
  category: string;
  rootCause: string | null;
  count: number;
  sessions: number;
}

export interface Store {
  db: Database.Database;
  getJournal(sessionId: string): JournalView | null;
  // Entries already written for other sessions of the same work: same repository and
  // title, started within `days` of this one. Used to avoid repeating findings when a
  // session is resumed several times.
  relatedJournals(sessionId: string, days?: number): Array<{ sessionId: string; startedAt: string; endedAt: string; entry: JournalEntry; recommendations: Recommendation[] }>;
  listJournal(): JournalListItem[];
  updateJournal(entryId: string, patch: Partial<Pick<JournalEntry, 'task' | 'successes' | 'friction' | 'improvements' | 'learning' | 'suggestedAction'>>): void;
  updateRecommendation(id: string, patch: Partial<Pick<Recommendation, 'approval' | 'feedback' | 'adoption' | 'subsequentResult'>>): Recommendation | null;
  listRecommendations(): Array<Recommendation & { sessionId: string; title: string | null; startedAt: string }>;
  // Lessons for a repository: approved recommendations of its sessions plus
  // personal guidelines from any repository. `includePending` adds the ones
  // not reviewed yet (useful before the first approvals).
  listLessons(opts: { repository: string | null; includePending?: boolean; limit?: number }): Lesson[];
  search(query: string, limit?: number): SearchHit[];
  getEventsByIds(sessionId: string, ids: string[]): Event[];
  // Claims the oldest pending job in one statement, so two processes never take the same one.
  nextJob(kind: string): Job | null;
  finishJob(id: number, error?: string): void;
  // Puts a claimed job back in the queue (interrupted, or a failure worth retrying).
  requeueJob(id: number): void;
  // Jobs left 'running' by a process that died are never picked up again.
  // Requeue those older than `minutes`; fail them after `maxAttempts`.
  // Age-based, because the server worker and the hook's `work` process can run
  // at the same time and must not reset each other's live job.
  recoverStaleJobs(kind: string, minutes: number, maxAttempts: number): number;
  retryFailedJobs(kind: string): number;
  // Cancels queued analyses the developer did not ask for by name (UI Analyze and
  // `--force` jobs are kept). Returns how many were cancelled.
  cancelPendingAnalyses(): number;
  countJobs(kind: string): { pending: number; running: number; failed: number };
  latestAnalysisJob(sessionId: string): AnalysisJobStatus | null;
  // True when an analysis of this session is queued or running.
  hasActiveAnalysis(sessionId: string): boolean;
  // `repository` null = every repository.
  observationCounts(since: string | null, until: string | null, repository?: string | null): CategoryCount[];
  sessionCountBetween(since: string | null, until: string | null, repository?: string | null): number;
  countSessions(): number;
  getSession(id: string): Session | null;
  getEvents(sessionId: string): Event[];
  saveAnalysis(sessionId: string, bundle: AnalysisBundle): void;
  getCheckpoint(sourcePath: string): string | null;
  setCheckpoint(sourcePath: string, fingerprint: string): void;
  upsertSession(session: Session, events: Event[]): void;
  hasSession(id: string): boolean;
  // The ended_at the stored analysis covered (null: not analyzed, or analyzed before this was recorded).
  analyzedThrough(id: string): string | null;
  deleteSession(id: string): void;
  listSessions(): SessionSummary[];
  // Adds a job. An analysis of a session that already has one waiting is not
  // queued twice: the waiting job is kept (and made a forced redo when this one
  // was). Returns whether a new job was added.
  enqueue(kind: string, payload: unknown): boolean;
  close(): void;
}

function migrate(db: Database.Database): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null };
  for (let v = row.v ?? 0; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.prepare('INSERT INTO schema_version(version) VALUES (?)').run(v + 1);
    })();
  }
}

// Transcripts and journals are private: owner-only directory and database.
function makePrivate(p: string, mode: number): void {
  try {
    if ((fs.statSync(p).mode & 0o077) !== 0) fs.chmodSync(p, mode);
  } catch {
    // missing or not ours: nothing to tighten
  }
}

// Journal text columns the developer can edit, and their JournalEntry keys.
const JOURNAL_COLUMNS: Record<string, string> = {
  task: 'task', successes: 'successes', friction: 'friction', improvements: 'improvements', learning: 'learning', suggested_action: 'suggestedAction',
};

// The columns of a journal row the developer edited. Rows edited before
// edited_fields existed count as fully edited.
function editedColumns(row: Record<string, unknown>): string[] {
  if (!row.edited_by_user) return [];
  if (typeof row.edited_fields !== 'string') return Object.keys(JOURNAL_COLUMNS);
  try {
    const cols = JSON.parse(row.edited_fields) as unknown;
    return Array.isArray(cols) ? cols.filter((c): c is string => typeof c === 'string' && c in JOURNAL_COLUMNS) : Object.keys(JOURNAL_COLUMNS);
  } catch {
    return Object.keys(JOURNAL_COLUMNS);
  }
}

export function openStore(dir = defaultDataDir()): Store {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  makePrivate(dir, 0o700);
  const dbPath = path.join(dir, 'data.db');
  const db = new Database(dbPath);
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) makePrivate(f, 0o600);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);

  const stmts = {
    getCheckpoint: db.prepare('SELECT fingerprint FROM checkpoints WHERE source_path = ?'),
    setCheckpoint: db.prepare(
      `INSERT INTO checkpoints(source_path, fingerprint, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(source_path) DO UPDATE SET fingerprint = excluded.fingerprint, updated_at = excluded.updated_at`,
    ),
    hasSession: db.prepare('SELECT 1 FROM sessions WHERE id = ?'),
    upsertSession: db.prepare(
      `INSERT INTO sessions(id, developer, repository, agent, agent_version, model, title, git_branch, started_at, ended_at, outcome, status, source_path)
       VALUES (@id, @developer, @repository, @agent, @agentVersion, @model, @title, @gitBranch, @startedAt, @endedAt, @outcome, @status, @sourcePath)
       ON CONFLICT(id) DO UPDATE SET
         repository = excluded.repository, agent_version = excluded.agent_version, model = excluded.model,
         title = excluded.title, git_branch = excluded.git_branch, started_at = excluded.started_at,
         ended_at = excluded.ended_at, source_path = excluded.source_path`,
    ),
    deleteEvents: db.prepare('DELETE FROM events WHERE session_id = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
    insertEvent: db.prepare(
      `INSERT INTO events(id, session_id, type, role, timestamp, content, parent_id, tool_name, tool_input, tool_use_id,
         is_error, is_meta, is_sidechain, agent_id, model, tokens_in, tokens_out, tokens_cache_read, tokens_cache_create, seq)
       VALUES (@id, @sessionId, @type, @role, @timestamp, @content, @parentId, @toolName, @toolInput, @toolUseId,
         @isError, @isMeta, @isSidechain, @agentId, @model, @tokensIn, @tokensOut, @tokensCacheRead, @tokensCacheCreate, @seq)`,
    ),
    listSessions: db.prepare(
      `SELECT s.id, s.title, s.repository, s.agent, s.model, s.started_at AS startedAt, s.ended_at AS endedAt, s.status,
         COALESCE(SUM(e.type = 'user_message' AND e.is_meta = 0 AND e.is_sidechain = 0), 0) AS userMessages,
         COALESCE(SUM(e.type = 'tool_call'), 0) AS toolCalls,
         COALESCE(SUM(e.type = 'tool_result' AND e.is_error = 1), 0) AS toolErrors,
         COALESCE(SUM(e.tokens_in), 0) + COALESCE(SUM(e.tokens_cache_read), 0) + COALESCE(SUM(e.tokens_cache_create), 0) AS tokensIn,
         COALESCE(SUM(e.tokens_out), 0) AS tokensOut,
         MAX(CASE WHEN e.tokens_in IS NOT NULL OR e.tokens_out IS NOT NULL THEN 1 ELSE 0 END) AS tokenUsageKnown
       FROM sessions s LEFT JOIN events e ON e.session_id = s.id
       GROUP BY s.id ORDER BY s.started_at DESC`,
    ),
    enqueue: db.prepare('INSERT INTO jobs(kind, payload) VALUES (?, ?)'),
    getSession: db.prepare(
      `SELECT id, developer, repository, agent, agent_version AS agentVersion, model, title, git_branch AS gitBranch,
         started_at AS startedAt, ended_at AS endedAt, outcome, status, source_path AS sourcePath FROM sessions WHERE id = ?`,
    ),
    getEvents: db.prepare(
      `SELECT id, session_id AS sessionId, type, role, timestamp, content, parent_id AS parentId, tool_name AS toolName,
         tool_input AS toolInput, tool_use_id AS toolUseId, is_error AS isError, is_meta AS isMeta, is_sidechain AS isSidechain,
         agent_id AS agentId, model, tokens_in AS tokensIn, tokens_out AS tokensOut, tokens_cache_read AS tokensCacheRead,
         tokens_cache_create AS tokensCacheCreate FROM events WHERE session_id = ? ORDER BY seq`,
    ),
    deleteObservations: db.prepare('DELETE FROM observations WHERE session_id = ?'),
    deleteJournal: db.prepare('DELETE FROM journal_entries WHERE session_id = ?'),
    insertObservation: db.prepare(
      `INSERT INTO observations(id, session_id, category, description, evidence, suspected_root_cause, confidence)
       VALUES (@id, @sessionId, @category, @description, @evidence, @suspectedRootCause, @confidence)`,
    ),
    insertJournal: db.prepare(
      `INSERT INTO journal_entries(id, session_id, task, successes, friction, improvements, learning, suggested_action, edited_by_user, edited_fields)
       VALUES (@id, @sessionId, @task, @successes, @friction, @improvements, @learning, @suggestedAction, @editedByUser, @editedFields)`,
    ),
    insertRecommendation: db.prepare(
      `INSERT INTO recommendations(id, journal_entry_id, proposed_action, asset_type, approval, adoption, subsequent_result, feedback)
       VALUES (@id, @journalEntryId, @proposedAction, @assetType, @approval, @adoption, @subsequentResult, @feedback)`,
    ),
    insertRun: db.prepare(
      `INSERT INTO analyzer_runs(id, session_id, stage, prompt_version, model, tokens_in, tokens_out, cost_usd)
       VALUES (@id, @sessionId, @stage, @promptVersion, @model, @tokensIn, @tokensOut, @costUsd)`,
    ),
    markAnalyzed: db.prepare(`UPDATE sessions SET status = 'analyzed', analyzed_through = ended_at WHERE id = ?`),
    analyzedThrough: db.prepare(`SELECT analyzed_through AS t FROM sessions WHERE id = ?`),
    relatedJournals: db.prepare(
      `SELECT j.*, s.id AS sid, s.started_at AS startedAt, s.ended_at AS endedAt FROM sessions me
         JOIN sessions s ON s.id != me.id AND s.title = me.title AND s.repository IS me.repository
         JOIN journal_entries j ON j.session_id = s.id
        WHERE me.id = ? AND ABS(julianday(s.started_at) - julianday(me.started_at)) <= ?
        ORDER BY s.ended_at`,
    ),
    getJournal: db.prepare(
      `SELECT id, session_id AS sessionId, task, successes, friction, improvements, learning, suggested_action AS suggestedAction,
         edited_by_user AS editedByUser FROM journal_entries WHERE session_id = ?`,
    ),
    getRecommendations: db.prepare(
      `SELECT id, journal_entry_id AS journalEntryId, proposed_action AS proposedAction, asset_type AS assetType, approval, adoption,
         subsequent_result AS subsequentResult, feedback FROM recommendations WHERE journal_entry_id = ? ORDER BY rowid`,
    ),
    getRecommendation: db.prepare(
      `SELECT id, journal_entry_id AS journalEntryId, proposed_action AS proposedAction, asset_type AS assetType, approval, adoption,
         subsequent_result AS subsequentResult, feedback FROM recommendations WHERE id = ?`,
    ),
    listRecommendations: db.prepare(
      `SELECT r.id, r.journal_entry_id AS journalEntryId, r.proposed_action AS proposedAction, r.asset_type AS assetType, r.approval,
         r.adoption, r.subsequent_result AS subsequentResult, r.feedback, s.id AS sessionId, s.title, s.started_at AS startedAt
       FROM recommendations r JOIN journal_entries j ON j.id = r.journal_entry_id JOIN sessions s ON s.id = j.session_id
       ORDER BY s.started_at DESC, r.rowid`,
    ),
    listLessons: db.prepare(
      `SELECT r.id, r.asset_type AS assetType, r.proposed_action AS proposedAction, j.learning, r.approval, r.feedback,
         s.id AS sessionId, s.title, s.repository, s.started_at AS startedAt
       FROM recommendations r JOIN journal_entries j ON j.id = r.journal_entry_id JOIN sessions s ON s.id = j.session_id
       WHERE r.approval != 'rejected' AND (r.approval = 'approved' OR @includePending = 1)
         AND (s.repository = @repository OR r.asset_type = 'personal_guideline')
       ORDER BY (r.approval = 'approved') DESC, s.started_at DESC LIMIT @limit`,
    ),
    getObservations: db.prepare(
      `SELECT id, session_id AS sessionId, category, description, evidence, suspected_root_cause AS suspectedRootCause, confidence
       FROM observations WHERE session_id = ? ORDER BY confidence DESC`,
    ),
    listJournal: db.prepare(
      `SELECT j.id AS entryId, s.id AS sessionId, s.title, s.repository, s.started_at AS startedAt, j.task, j.learning
       FROM journal_entries j JOIN sessions s ON s.id = j.session_id ORDER BY s.started_at DESC`,
    ),
    searchEvents: db.prepare(
      `SELECT e.session_id AS sessionId, s.title, s.started_at AS startedAt, e.id AS eventId,
         snippet(events_fts, 0, '«', '»', '…', 12) AS snippet
       FROM events_fts f JOIN events e ON e.rowid = f.rowid JOIN sessions s ON s.id = e.session_id
       WHERE events_fts MATCH ? AND e.type IN ('user_message', 'assistant_message') ORDER BY rank LIMIT ?`,
    ),
    searchJournal: db.prepare(
      `SELECT s.id AS sessionId, s.title, s.started_at AS startedAt, j.task || ' — ' || j.learning AS snippet
       FROM journal_entries j JOIN sessions s ON s.id = j.session_id
       WHERE j.task LIKE ? OR j.learning LIKE ? OR j.successes LIKE ? OR j.friction LIKE ? OR j.improvements LIKE ? OR j.suggested_action LIKE ?
       ORDER BY s.started_at DESC LIMIT ?`,
    ),
    claimJob: db.prepare(
      `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = datetime('now')
       WHERE id = (SELECT candidate.id FROM jobs candidate WHERE candidate.kind = ? AND candidate.status = 'pending'
         AND NOT EXISTS (SELECT 1 FROM jobs running WHERE running.kind = candidate.kind AND running.status = 'running'
           AND json_extract(running.payload, '$.sessionId') = json_extract(candidate.payload, '$.sessionId'))
         ORDER BY candidate.id LIMIT 1)
       RETURNING id, kind, payload, attempts`,
    ),
    finishJob: db.prepare(`UPDATE jobs SET status = ?, error = ?, updated_at = datetime('now') WHERE id = ?`),
    requeueJob: db.prepare(`UPDATE jobs SET status = 'pending', updated_at = datetime('now') WHERE id = ? AND status = 'running'`),
    failStaleJobs: db.prepare(
      `UPDATE jobs SET status = 'failed', error = 'Analysis was interrupted repeatedly. Retry the session.', updated_at = datetime('now')
       WHERE kind = ? AND status = 'running' AND updated_at < datetime('now', ?) AND attempts >= ?`,
    ),
    requeueStaleJobs: db.prepare(
      `UPDATE jobs SET status = 'pending', updated_at = datetime('now') WHERE kind = ? AND status = 'running' AND updated_at < datetime('now', ?)`,
    ),
    retryFailedJobs: db.prepare(`UPDATE jobs SET status = 'pending', attempts = 0, error = NULL, updated_at = datetime('now') WHERE kind = ? AND status = 'failed'`),
    cancelPendingAnalyses: db.prepare(
      `UPDATE jobs SET status = 'cancelled', updated_at = datetime('now')
       WHERE kind = 'analyze' AND status = 'pending' AND COALESCE(json_extract(payload, '$.force'), 0) != 1`,
    ),
    hasActiveAnalysis: db.prepare(
      `SELECT 1 FROM jobs WHERE kind = 'analyze' AND status IN ('pending', 'running') AND json_extract(payload, '$.sessionId') = ? LIMIT 1`,
    ),
    countSessions: db.prepare('SELECT COUNT(*) AS n FROM sessions'),
    countJobs: db.prepare(
      `SELECT SUM(status = 'pending') AS pending, SUM(status = 'running') AS running, SUM(status = 'failed') AS failed FROM jobs WHERE kind = ?`,
    ),
    latestAnalysisJob: db.prepare(`SELECT status, error FROM jobs WHERE kind = 'analyze' AND json_extract(payload, '$.sessionId') = ? ORDER BY id DESC LIMIT 1`),
    observationCounts: db.prepare(
      `SELECT o.category, o.suspected_root_cause AS rootCause, COUNT(*) AS count, COUNT(DISTINCT o.session_id) AS sessions
       FROM observations o JOIN sessions s ON s.id = o.session_id
       WHERE (@since IS NULL OR s.started_at >= @since) AND (@until IS NULL OR s.started_at < @until)
         AND (@repository IS NULL OR s.repository = @repository)
       GROUP BY o.category, o.suspected_root_cause ORDER BY count DESC`,
    ),
    sessionCountBetween: db.prepare(
      `SELECT COUNT(*) AS n FROM sessions WHERE (@since IS NULL OR started_at >= @since) AND (@until IS NULL OR started_at < @until)
         AND (@repository IS NULL OR repository = @repository)`,
    ),
  };

  const parseJournal = (r: Record<string, unknown>): JournalEntry => ({
    ...(r as unknown as JournalEntry),
    successes: JSON.parse(r.successes as string),
    friction: JSON.parse(r.friction as string),
    improvements: JSON.parse(r.improvements as string),
    editedByUser: Boolean(r.editedByUser),
  });
  const parseObservation = (r: Record<string, unknown>): Observation => ({ ...(r as unknown as Observation), evidence: JSON.parse(r.evidence as string) });

  const normalizeAction = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

  const ftsQuery = (q: string) =>
    q
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => `"${t.replace(/"/g, '')}"`)
      .join(' ');

  const saveAnalysis = db.transaction((sessionId: string, b: AnalysisBundle) => {
    // A re-analysis must not throw away the developer's verdicts: a new
    // recommendation with the same action keeps its approval and feedback.
    const previous = new Map<string, Recommendation>();
    const old = db.prepare('SELECT * FROM journal_entries WHERE session_id = ?').get(sessionId) as Record<string, unknown> | undefined;
    if (old) for (const r of stmts.getRecommendations.all(old.id) as Recommendation[]) previous.set(normalizeAction(r.proposedAction), r);
    // Text the developer edited stays as they wrote it; the rest is the new analysis.
    const kept = old ? editedColumns(old) : [];
    stmts.deleteObservations.run(sessionId);
    stmts.deleteJournal.run(sessionId); // recommendations cascade
    for (const o of b.observations) stmts.insertObservation.run({ ...o, evidence: JSON.stringify(o.evidence) });
    if (b.journal) {
      const row: Record<string, unknown> = {
        ...b.journal,
        successes: JSON.stringify(b.journal.successes),
        friction: JSON.stringify(b.journal.friction),
        improvements: JSON.stringify(b.journal.improvements),
        editedByUser: kept.length ? 1 : 0,
        editedFields: kept.length ? JSON.stringify(kept) : null,
      };
      for (const col of kept) row[JOURNAL_COLUMNS[col]] = old![col];
      stmts.insertJournal.run(row);
      for (const r of b.recommendations) {
        const kept = previous.get(normalizeAction(r.proposedAction));
        stmts.insertRecommendation.run(kept ? { ...r, approval: kept.approval, feedback: kept.feedback, adoption: kept.adoption, subsequentResult: kept.subsequentResult } : r);
      }
    }
    for (const r of b.runs) stmts.insertRun.run({ ...r, id: randomUUID(), sessionId });
    stmts.markAnalyzed.run(sessionId);
  });

  const waitingAnalysis = db.prepare(
    `SELECT id, payload FROM jobs WHERE kind = 'analyze' AND status = 'pending' AND json_extract(payload, '$.sessionId') = ? ORDER BY id LIMIT 1`,
  );
  const enqueue = db.transaction((kind: string, payload: unknown): boolean => {
    const sessionId = kind === 'analyze' && payload && typeof payload === 'object' ? (payload as { sessionId?: unknown }).sessionId : undefined;
    if (typeof sessionId === 'string') {
      const waiting = waitingAnalysis.get(sessionId) as { id: number; payload: string } | undefined;
      if (waiting) {
        const old = JSON.parse(waiting.payload) as Record<string, unknown>;
        if ((payload as { force?: unknown }).force === true && old.force !== true) {
          db.prepare(`UPDATE jobs SET payload = ?, updated_at = datetime('now') WHERE id = ?`).run(JSON.stringify({ ...old, force: true }), waiting.id);
        }
        return false;
      }
    }
    stmts.enqueue.run(kind, JSON.stringify(payload));
    return true;
  });

  const upsertSession = db.transaction((session: Session, events: Event[]) => {
    stmts.upsertSession.run(session);
    stmts.deleteEvents.run(session.id);
    events.forEach((e, seq) =>
      stmts.insertEvent.run({
        ...e,
        isError: e.isError ? 1 : 0,
        isMeta: e.isMeta ? 1 : 0,
        isSidechain: e.isSidechain ? 1 : 0,
        seq,
      }),
    );
  });

  const toEvent = (r: Record<string, unknown>): Event =>
    ({ ...r, isError: Boolean(r.isError), isMeta: Boolean(r.isMeta), isSidechain: Boolean(r.isSidechain) }) as Event;

  return {
    db,
    getJournal: (sessionId) => {
      const row = stmts.getJournal.get(sessionId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const entry = parseJournal(row);
      return {
        entry,
        recommendations: stmts.getRecommendations.all(entry.id) as Recommendation[],
        observations: (stmts.getObservations.all(sessionId) as Record<string, unknown>[]).map(parseObservation),
      };
    },
    relatedJournals: (sessionId, days = 14) =>
      (stmts.relatedJournals.all(sessionId, days) as Record<string, unknown>[]).map((r) => ({
        sessionId: r.sid as string,
        startedAt: r.startedAt as string,
        endedAt: r.endedAt as string,
        entry: parseJournal(r),
        recommendations: stmts.getRecommendations.all(r.id) as Recommendation[],
      })),
    listJournal: () => stmts.listJournal.all() as JournalListItem[],
    updateJournal: (entryId, patch) => {
      const sets: string[] = [];
      const params: Record<string, unknown> = { id: entryId };
      const edited = new Set<string>();
      for (const [col, key] of Object.entries(JOURNAL_COLUMNS)) {
        const v = (patch as Record<string, unknown>)[key];
        if (v === undefined) continue;
        sets.push(`${col} = @${key}`);
        params[key] = typeof v === 'string' || v === null ? v : JSON.stringify(v);
        edited.add(col);
      }
      if (!sets.length) return;
      const row = db.prepare('SELECT edited_by_user, edited_fields FROM journal_entries WHERE id = ?').get(entryId) as Record<string, unknown> | undefined;
      if (!row) return;
      for (const col of editedColumns(row)) edited.add(col);
      params.editedFields = JSON.stringify([...edited]);
      db.prepare(`UPDATE journal_entries SET ${sets.join(', ')}, edited_by_user = 1, edited_fields = @editedFields, updated_at = datetime('now') WHERE id = @id`).run(params);
    },
    updateRecommendation: (id, patch) => {
      const cols: Record<string, string> = { approval: 'approval', feedback: 'feedback', adoption: 'adoption', subsequentResult: 'subsequent_result' };
      const sets: string[] = [];
      const params: Record<string, unknown> = { id };
      for (const [k, v] of Object.entries(patch)) {
        if (!(k in cols) || v === undefined) continue;
        sets.push(`${cols[k]} = @${k}`);
        params[k] = v;
      }
      if (sets.length) db.prepare(`UPDATE recommendations SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = @id`).run(params);
      return (stmts.getRecommendation.get(id) as Recommendation | undefined) ?? null;
    },
    listRecommendations: () => stmts.listRecommendations.all() as Array<Recommendation & { sessionId: string; title: string | null; startedAt: string }>,
    listLessons: ({ repository, includePending = false, limit = 20 }) =>
      stmts.listLessons.all({ repository, includePending: includePending ? 1 : 0, limit }) as Lesson[],
    search: (query, limit = 30) => {
      const like = `%${query}%`;
      const journal = (stmts.searchJournal.all(like, like, like, like, like, like, limit) as Omit<SearchHit, 'kind' | 'eventId'>[]).map(
        (h) => ({ ...h, kind: 'journal' as const, eventId: null }),
      );
      let events: SearchHit[] = [];
      try {
        events = (stmts.searchEvents.all(ftsQuery(query), limit) as Omit<SearchHit, 'kind'>[]).map((h) => ({ ...h, kind: 'event' as const }));
      } catch {
        // malformed FTS query: fall back to journal hits only
      }
      return [...journal, ...events];
    },
    getEventsByIds: (sessionId, ids) => {
      if (!ids.length) return [];
      const rows = db
        .prepare(
          `SELECT id, session_id AS sessionId, type, role, timestamp, content, parent_id AS parentId, tool_name AS toolName,
             tool_input AS toolInput, tool_use_id AS toolUseId, is_error AS isError, is_meta AS isMeta, is_sidechain AS isSidechain,
             agent_id AS agentId, model, tokens_in AS tokensIn, tokens_out AS tokensOut, tokens_cache_read AS tokensCacheRead,
             tokens_cache_create AS tokensCacheCreate FROM events WHERE session_id = ? AND id IN (${ids.map(() => '?').join(',')}) ORDER BY seq`,
        )
        .all(sessionId, ...ids) as Record<string, unknown>[];
      return rows.map(toEvent);
    },
    nextJob: (kind) => {
      const row = stmts.claimJob.get(kind) as { id: number; kind: string; payload: string; attempts: number } | undefined;
      if (!row) return null;
      return { ...row, payload: JSON.parse(row.payload) as Record<string, unknown> };
    },
    finishJob: (id, error) => void stmts.finishJob.run(error ? 'failed' : 'done', error ?? null, id),
    requeueJob: (id) => void stmts.requeueJob.run(id),
    recoverStaleJobs: db.transaction((kind: string, minutes: number, maxAttempts: number) => {
      const age = `-${minutes} minutes`;
      stmts.failStaleJobs.run(kind, age, maxAttempts);
      return stmts.requeueStaleJobs.run(kind, age).changes;
    }),
    retryFailedJobs: (kind) => stmts.retryFailedJobs.run(kind).changes,
    cancelPendingAnalyses: () => stmts.cancelPendingAnalyses.run().changes,
    hasActiveAnalysis: (sessionId) => stmts.hasActiveAnalysis.get(sessionId) !== undefined,
    countSessions: () => (stmts.countSessions.get() as { n: number }).n,
    countJobs: (kind) => {
      const r = stmts.countJobs.get(kind) as { pending: number | null; running: number | null; failed: number | null };
      return { pending: r.pending ?? 0, running: r.running ?? 0, failed: r.failed ?? 0 };
    },
    latestAnalysisJob: (id) => (stmts.latestAnalysisJob.get(id) as AnalysisJobStatus | undefined) ?? null,
    observationCounts: (since, until, repository = null) => stmts.observationCounts.all({ since, until, repository }) as CategoryCount[],
    sessionCountBetween: (since, until, repository = null) => (stmts.sessionCountBetween.get({ since, until, repository }) as { n: number }).n,
    getSession: (id) => (stmts.getSession.get(id) as Session | undefined) ?? null,
    getEvents: (id) => (stmts.getEvents.all(id) as Record<string, unknown>[]).map(toEvent),
    saveAnalysis,
    getCheckpoint: (p) => (stmts.getCheckpoint.get(p) as { fingerprint: string } | undefined)?.fingerprint ?? null,
    setCheckpoint: (p, f) => void stmts.setCheckpoint.run(p, f),
    hasSession: (id) => stmts.hasSession.get(id) !== undefined,
    analyzedThrough: (id) => (stmts.analyzedThrough.get(id) as { t: string | null } | undefined)?.t ?? null,
    upsertSession,
    deleteSession: (id) => void stmts.deleteSession.run(id),
    listSessions: () => stmts.listSessions.all() as SessionSummary[],
    enqueue: (kind, payload) => enqueue(kind, payload),
    close: () => db.close(),
  };
}
