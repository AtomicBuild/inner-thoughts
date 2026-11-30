// The overview: what the developer should look at now. One function for the
// CLI (`inner-thoughts overview`, read by the Claude Code pane) and the web
// UI's Home (`/api/overview`), so the two never drift.
import type { Store } from '@inner-thoughts/store';
import { currentMondayUtc, weeklyReflection, WEEK_MS } from './reflect.js';

export interface OverviewOptions {
  repository: string;
  scope: 'repo' | 'all';
  weeks?: number;
}

export interface Overview {
  repository: string;
  scope: 'repo' | 'all';
  generatedAt: string;
  lessonsInPlay: number;
  totals: { sessions: number; analyzed: number; approved: number; pending: number; rejected: number };
  pending: Array<{
    id: string;
    assetType: string;
    proposedAction: string;
    learning: string;
    sessionId: string;
    title: string | null;
    repository: string | null;
    startedAt: string;
  }>;
  week: {
    weekStart: string;
    sessions: number;
    previousSessions: number;
    top: Array<{ category: string; count: number; previous: number; rootCause: string }>;
    text: string;
  };
  weeks: Array<{ weekStart: string; sessions: number; friction: number }>;
  recent: Array<{ sessionId: string; title: string | null; repository: string | null; startedAt: string; task: string; learning: string; pending: number }>;
  repositories: string[];
}

export function buildOverview(store: Store, opts: OverviewOptions): Overview {
  const { repository } = opts;
  const all = opts.scope === 'all';
  const sessions = store.listSessions();
  const repoOf = new Map(sessions.map((s) => [s.id, s.repository]));
  const inScope = (sessionId: string) => all || repoOf.get(sessionId) === repository;
  const recs = store.listRecommendations().filter((r) => inScope(r.sessionId));
  const entries = store.listJournal().filter((e) => inScope(e.sessionId));
  const pendingBySession = new Map<string, number>();
  for (const r of recs) if (r.approval === 'pending') pendingBySession.set(r.sessionId, (pendingBySession.get(r.sessionId) ?? 0) + 1);
  const learningOf = new Map(entries.map((e) => [e.sessionId, e.learning]));
  const pending = recs
    .filter((r) => r.approval === 'pending')
    .map((r) => ({
      id: r.id,
      assetType: r.assetType,
      proposedAction: r.proposedAction,
      learning: learningOf.get(r.sessionId) ?? '',
      sessionId: r.sessionId,
      title: r.title,
      repository: repoOf.get(r.sessionId) ?? null,
      startedAt: r.startedAt,
    }));
  const recent = entries.slice(0, 5).map((e) => ({
    sessionId: e.sessionId,
    title: e.title,
    repository: e.repository,
    startedAt: e.startedAt,
    task: e.task,
    learning: e.learning,
    pending: pendingBySession.get(e.sessionId) ?? 0,
  }));

  // Every count below follows the same scope as the totals.
  const scopeRepo = all ? null : repository;
  const weeks: Overview['weeks'] = [];
  const monday = currentMondayUtc();
  const n = Math.min(26, Math.max(1, opts.weeks ?? 8));
  for (let i = n - 1; i >= 0; i--) {
    const start = monday - i * WEEK_MS;
    const since = new Date(start).toISOString();
    const until = new Date(start + WEEK_MS).toISOString();
    const friction = store
      .observationCounts(since, until, scopeRepo)
      .filter((c) => c.category !== 'effective-practice')
      .reduce((a, c) => a + c.count, 0);
    weeks.push({ weekStart: since.slice(0, 10), sessions: store.sessionCountBetween(since, until, scopeRepo), friction });
  }
  const reflection = weeklyReflection(store, 0, scopeRepo);
  const scoped = all ? sessions : sessions.filter((s) => s.repository === repository);
  return {
    repository,
    scope: all ? 'all' : 'repo',
    generatedAt: new Date().toISOString(),
    // For one repository: what the mod injects there. For all: every approved recommendation.
    lessonsInPlay: all ? recs.filter((r) => r.approval === 'approved').length : store.listLessons({ repository, limit: 200 }).length,
    totals: {
      sessions: scoped.length,
      analyzed: scoped.filter((s) => s.status === 'analyzed').length,
      approved: recs.filter((r) => r.approval === 'approved').length,
      pending: pending.length,
      rejected: recs.filter((r) => r.approval === 'rejected').length,
    },
    pending,
    week: { weekStart: reflection.weekStart, sessions: reflection.sessions, previousSessions: reflection.previousSessions, top: reflection.top, text: reflection.text },
    weeks,
    recent,
    repositories: [...new Set(sessions.map((s) => s.repository).filter((r): r is string => Boolean(r)))].sort(),
  };
}
