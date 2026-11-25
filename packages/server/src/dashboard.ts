// The dashboard: is the agent getting better? Trends over the last weeks
// (corrections and friction per session, friction by root cause), the lessons
// in play and how often they were applied, the recommendation funnel and the
// /inner-compare votes. Computed from the store, no LLM.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isCorrection } from '@inner-thoughts/analysis';
import { defaultDataDir, type Store } from '@inner-thoughts/store';

export interface DashboardWeek {
  weekStart: string;
  sessions: number;
  corrections: number;
  toolErrors: number;
  friction: number;
  byCause: { developer: number; agent: number; environment: number };
  lessonsApplied: number;
}

export interface Dashboard {
  repository: string | null;
  generatedAt: string;
  weeks: DashboardWeek[];
  kpis: {
    sessions: number;
    analyzed: number;
    lessonsInPlay: number;
    lessonsApplied: number;
    // Last 4 weeks vs the 4 before, per analyzed session.
    correctionsPerSession: { current: number | null; previous: number | null };
    frictionPerSession: { current: number | null; previous: number | null };
  };
  funnel: { proposed: number; approved: number; rejected: number; done: number; useful: number; incorrect: number };
  compare: { votes: number; lessons: number; baseline: number; same: number };
  topFriction: Array<{ category: string; count: number; previous: number; rootCause: string | null }>;
  repositories: string[];
}

const CAUSES = ['developer', 'agent', 'environment'] as const;

export function buildDashboard(store: Store, opts: { repository: string | null; weeks?: number }): Dashboard {
  const db = store.db;
  const repo = opts.repository;
  const n = Math.min(26, Math.max(4, opts.weeks ?? 8));
  const now = new Date();
  const day = (now.getUTCDay() + 6) % 7;
  const monday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day);
  const since = new Date(monday - (n - 1) * 7 * 86400000).toISOString();
  const weekOf = (iso: string) => {
    const t = Date.parse(iso);
    return Math.floor((t - (monday - (n - 1) * 7 * 86400000)) / (7 * 86400000));
  };
  const weeks: DashboardWeek[] = [];
  for (let i = 0; i < n; i++) {
    weeks.push({
      weekStart: new Date(monday - (n - 1 - i) * 7 * 86400000).toISOString().slice(0, 10),
      sessions: 0,
      corrections: 0,
      toolErrors: 0,
      friction: 0,
      byCause: { developer: 0, agent: 0, environment: 0 },
      lessonsApplied: 0,
    });
  }
  const at = (iso: string) => {
    const w = weekOf(iso);
    return w >= 0 && w < n ? weeks[w] : null;
  };
  const repoWhere = repo ? 'AND s.repository = @repo' : '';
  const params = { repo: repo ?? '', since };

  const sessions = db
    .prepare(`SELECT s.id, s.started_at AS startedAt, s.status FROM sessions s WHERE s.started_at >= @since ${repoWhere}`)
    .all(params) as Array<{ id: string; startedAt: string; status: string }>;
  const analyzedIds = new Set(sessions.filter((s) => s.status === 'analyzed').map((s) => s.id));
  for (const s of sessions) {
    const w = at(s.startedAt);
    if (w) w.sessions++;
  }

  // Developer corrections: messages on the main thread that read as one.
  const userMsgs = db
    .prepare(
      `SELECT s.started_at AS startedAt, e.content FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.type = 'user_message' AND e.is_meta = 0 AND e.is_sidechain = 0 AND s.started_at >= @since ${repoWhere}`,
    )
    .all(params) as Array<{ startedAt: string; content: string }>;
  for (const m of userMsgs) {
    const w = at(m.startedAt);
    if (w && isCorrection(m.content)) w.corrections++;
  }

  const errors = db
    .prepare(
      `SELECT s.started_at AS startedAt, COUNT(*) AS n FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.type = 'tool_result' AND e.is_error = 1 AND s.started_at >= @since ${repoWhere} GROUP BY s.id`,
    )
    .all(params) as Array<{ startedAt: string; n: number }>;
  for (const r of errors) {
    const w = at(r.startedAt);
    if (w) w.toolErrors += r.n;
  }

  // "Applying an Inner Thoughts lesson from session …": the mod asks the model
  // to say so in one line whenever a lesson changed what it did.
  const applied = db
    .prepare(
      `SELECT s.started_at AS startedAt FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.type = 'assistant_message' AND (e.content LIKE 'Applying an Inner Thoughts lesson%' OR e.content LIKE '%' || char(10) || 'Applying an Inner Thoughts lesson%')
       AND s.started_at >= @since ${repoWhere}`,
    )
    .all(params) as Array<{ startedAt: string }>;
  for (const r of applied) {
    const w = at(r.startedAt);
    if (w) w.lessonsApplied++;
  }
  const lessonsAppliedTotal = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM events e JOIN sessions s ON s.id = e.session_id
         WHERE e.type = 'assistant_message' AND (e.content LIKE 'Applying an Inner Thoughts lesson%' OR e.content LIKE '%' || char(10) || 'Applying an Inner Thoughts lesson%') ${repoWhere}`,
      )
      .get(params) as { n: number }
  ).n;

  const obs = db
    .prepare(
      `SELECT s.started_at AS startedAt, o.category, o.suspected_root_cause AS rootCause FROM observations o JOIN sessions s ON s.id = o.session_id
       WHERE o.category != 'effective-practice' AND s.started_at >= @since ${repoWhere}`,
    )
    .all(params) as Array<{ startedAt: string; category: string; rootCause: string | null }>;
  const half = Math.floor(n / 2);
  const cur = new Map<string, { count: number; causes: Map<string, number> }>();
  const prev = new Map<string, number>();
  for (const o of obs) {
    const i = weekOf(o.startedAt);
    const w = i >= 0 && i < n ? weeks[i] : null;
    if (!w) continue;
    w.friction++;
    const cause = (CAUSES as readonly string[]).includes(o.rootCause ?? '') ? (o.rootCause as (typeof CAUSES)[number]) : 'environment';
    w.byCause[cause]++;
    if (i >= n - half) {
      const e = cur.get(o.category) ?? { count: 0, causes: new Map() };
      e.count++;
      e.causes.set(o.rootCause ?? '?', (e.causes.get(o.rootCause ?? '?') ?? 0) + 1);
      cur.set(o.category, e);
    } else if (i >= n - 2 * half) {
      prev.set(o.category, (prev.get(o.category) ?? 0) + 1);
    }
  }
  const topFriction = [...cur.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 5)
    .map(([category, e]) => ({
      category,
      count: e.count,
      previous: prev.get(category) ?? 0,
      rootCause: [...e.causes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    }));

  // Last `half` weeks vs the `half` before. Corrections exist for every
  // captured session; friction only for analyzed ones, so each gets its own
  // denominator.
  const rate = (from: number, to: number, pick: (w: DashboardWeek) => number, onlyAnalyzed: boolean) => {
    const slice = weeks.slice(from, to);
    const denom = sessions.filter((s) => {
      const i = weekOf(s.startedAt);
      return i >= from && i < to && (!onlyAnalyzed || analyzedIds.has(s.id));
    }).length;
    if (denom === 0) return null;
    return Math.round((slice.reduce((a, w) => a + pick(w), 0) / denom) * 100) / 100;
  };
  const correctionsPerSession = { current: rate(n - half, n, (w) => w.corrections, false), previous: rate(n - 2 * half, n - half, (w) => w.corrections, false) };
  const frictionPerSession = { current: rate(n - half, n, (w) => w.friction, true), previous: rate(n - 2 * half, n - half, (w) => w.friction, true) };

  const allSessions = store.listSessions().filter((s) => !repo || s.repository === repo);
  const recs = store.listRecommendations().filter((r) => !repo || allSessions.some((s) => s.id === r.sessionId));
  const funnel = {
    proposed: recs.length,
    approved: recs.filter((r) => r.approval === 'approved').length,
    rejected: recs.filter((r) => r.approval === 'rejected').length,
    done: recs.filter((r) => r.feedback === 'completed').length,
    useful: recs.filter((r) => r.feedback === 'useful').length,
    incorrect: recs.filter((r) => r.feedback === 'incorrect').length,
  };

  const compare = { votes: 0, lessons: 0, baseline: 0, same: 0 };
  try {
    const lines = fs.readFileSync(path.join(defaultDataDir(), 'compare-votes.jsonl'), 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      const v = JSON.parse(line) as { winner?: string; repository?: string };
      if (repo && v.repository !== repo) continue;
      compare.votes++;
      if (v.winner === 'lessons') compare.lessons++;
      else if (v.winner === 'baseline') compare.baseline++;
      else compare.same++;
    }
  } catch {
    // no votes yet
  }

  return {
    repository: repo,
    generatedAt: new Date().toISOString(),
    weeks,
    kpis: {
      sessions: allSessions.length,
      analyzed: allSessions.filter((s) => s.status === 'analyzed').length,
      lessonsInPlay: repo ? store.listLessons({ repository: repo, limit: 500 }).length : funnel.approved,
      lessonsApplied: lessonsAppliedTotal,
      correctionsPerSession,
      frictionPerSession,
    },
    funnel,
    compare,
    topFriction,
    repositories: [...new Set(store.listSessions().map((s) => s.repository).filter((r): r is string => Boolean(r)))].sort(),
  };
}
