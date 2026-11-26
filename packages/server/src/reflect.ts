// Weekly reflection (PRD 5C): built from stored observations and
// recommendations only, no new LLM call.
import type { Store } from '@inner-thoughts/store';

export interface Reflection {
  weekStart: string;
  sessions: number;
  previousSessions: number;
  top: Array<{ category: string; count: number; previous: number; rootCause: string }>;
  openRecommendations: number;
  approvedNotCompleted: Array<{ id: string; proposedAction: string; title: string | null }>;
  text: string;
}

export const WEEK_MS = 7 * 86_400_000;

// Monday 00:00 UTC of the current week (ms since epoch). Shared by every weekly view.
export function currentMondayUtc(now = new Date()): number {
  const day = (now.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day);
}

// `repository` null = every repository.
export function weeklyReflection(store: Store, weeksAgo = 0, repository: string | null = null): Reflection {
  const monday = new Date(currentMondayUtc() - weeksAgo * WEEK_MS);
  const since = monday.toISOString();
  const until = new Date(monday.getTime() + 7 * 86400000).toISOString();
  const prevSince = new Date(monday.getTime() - 7 * 86400000).toISOString();

  const agg = (rows: ReturnType<Store['observationCounts']>) => {
    const m = new Map<string, { count: number; causes: Map<string, number> }>();
    for (const r of rows) {
      const e = m.get(r.category) ?? { count: 0, causes: new Map() };
      e.count += r.count;
      e.causes.set(r.rootCause ?? '?', (e.causes.get(r.rootCause ?? '?') ?? 0) + r.count);
      m.set(r.category, e);
    }
    return m;
  };
  const cur = agg(store.observationCounts(since, until, repository));
  const prev = agg(store.observationCounts(prevSince, since, repository));
  const top = [...cur.entries()]
    .filter(([c]) => c !== 'effective-practice')
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 5)
    .map(([category, e]) => ({
      category,
      count: e.count,
      previous: prev.get(category)?.count ?? 0,
      rootCause: [...e.causes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '?',
    }));
  const repoOf = repository === null ? null : new Map(store.listSessions().map((s) => [s.id, s.repository]));
  const recs = store.listRecommendations().filter((r) => repoOf === null || repoOf.get(r.sessionId) === repository);
  const approvedNotCompleted = recs.filter((r) => r.approval === 'approved' && r.feedback !== 'completed').map((r) => ({ id: r.id, proposedAction: r.proposedAction, title: r.title }));
  const sessions = store.sessionCountBetween(since, until, repository);
  const previousSessions = store.sessionCountBetween(prevSince, since, repository);

  const lines = [`Week of ${since.slice(0, 10)}: ${sessions} sessions (previous week ${previousSessions}).`];
  if (top.length === 0) lines.push('No friction observations recorded this week.');
  else {
    lines.push('Most frequent friction:');
    for (const t of top) {
      const trend = t.previous === 0 ? 'new' : t.count > t.previous ? `up from ${t.previous}` : t.count < t.previous ? `down from ${t.previous}` : 'same as last week';
      lines.push(`  - ${t.category}: ${t.count} (${trend}; mostly ${t.rootCause})`);
    }
  }
  const effective = cur.get('effective-practice')?.count ?? 0;
  if (effective) lines.push(`Effective practices noted: ${effective}.`);
  lines.push(`Recommendations pending your review: ${recs.filter((r) => r.approval === 'pending').length}.`);
  if (approvedNotCompleted.length) {
    lines.push('Approved but not yet marked completed:');
    for (const r of approvedNotCompleted.slice(0, 5)) lines.push(`  - ${r.proposedAction}`);
  }
  return { weekStart: since.slice(0, 10), sessions, previousSessions, top, openRecommendations: recs.filter((r) => r.approval === 'pending').length, approvedNotCompleted, text: lines.join('\n') };
}
