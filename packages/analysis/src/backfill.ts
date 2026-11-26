// Backfill estimate for `init`: how many past sessions each window would
// analyze, what that costs, and how it compares with the developer's own
// Claude Code usage in the same period. Plan limits are not published, so the
// share is relative to their usage (API-price equivalent), not to the plan.
import type { Store } from '@inner-thoughts/store';
import { computeSignals } from './signals.js';

// $/MTok: input, output, cache read. Cache writes are priced at 1.25x input.
// Most specific first: the first key contained in the model id wins.
const PRICES: Array<[string, number, number, number]> = [
  ['fable-5-2', 8, 40, 0.2], ['mythos-5-2', 8, 40, 0.2], ['fable', 10, 50, 1], ['mythos', 10, 50, 1],
  ['opus-5-5', 4, 20, 0.2], ['opus', 5, 25, 0.5],
  ['sonnet-5-5', 2, 10, 0.1], ['sonnet-5', 2, 10, 0.2], ['sonnet', 3, 15, 0.3],
  ['haiku-5-5', 0.1, 0.5, 0.01], ['haiku', 1, 5, 0.1],
];
const ALIASES: Record<string, string> = { sonnet: 'sonnet-5-5', opus: 'opus-5-5', haiku: 'haiku-5-5', fable: 'fable-5-2' };

// Measured on the pilot (prompts v3, Sonnet 5.5): observations + journal.
export const COST_PER_SESSION_SONNET_USD = 0.07;

function price(model: string): [number, number, number] | null {
  const id = ALIASES[model] ?? model;
  const row = PRICES.find(([key]) => id.includes(key));
  return row ? [row[1], row[2], row[3]] : null;
}

// Scales the pilot cost by input price; unknown ids and "default" assume Sonnet.
export function analysisCostPerSession(claudeModel = 'sonnet'): number {
  const p = price(claudeModel) ?? price('sonnet')!;
  return COST_PER_SESSION_SONNET_USD * (p[0] / price('sonnet')![0]);
}

export interface BackfillOption {
  days: number;
  sessionIds: string[]; // not trivial, not analyzed, not already queued
  claudeSessions: number;
  codexSessions: number;
  costUsd: number; // Claude analysis only; Codex does not report cost
  usageUsd: number; // API-price equivalent of the Claude Code sessions in the window
  sharePct: number | null; // costUsd / usageUsd; null without token data
}

export interface BackfillEstimate {
  perSessionUsd: number;
  perSessionSharePct: number | null; // vs. an average Claude Code session in the largest window
  options: BackfillOption[];
}

function usageUsd(store: Store, since: string): { usd: number; sessions: number } {
  const rows = store.db.prepare(
    `SELECT e.model AS model, SUM(e.tokens_in) AS i, SUM(e.tokens_out) AS o, SUM(e.tokens_cache_read) AS cr, SUM(e.tokens_cache_create) AS cw,
       COUNT(DISTINCT e.session_id) AS sessions
     FROM events e JOIN sessions s ON s.id = e.session_id
     WHERE s.agent = 'claude-code' AND s.ended_at >= ? AND e.model IS NOT NULL
     GROUP BY e.model`,
  ).all(since) as Array<{ model: string; i: number | null; o: number | null; cr: number | null; cw: number | null }>;
  let usd = 0;
  for (const r of rows) {
    const p = price(r.model);
    if (!p) continue;
    usd += ((r.i ?? 0) * p[0] + (r.o ?? 0) * p[1] + (r.cr ?? 0) * p[2] + (r.cw ?? 0) * p[0] * 1.25) / 1e6;
  }
  const sessions = (store.db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE agent = 'claude-code' AND ended_at >= ?`).get(since) as { n: number }).n;
  return { usd, sessions };
}

export function estimateBackfill(store: Store, opts: { windows?: number[]; claudeModel?: string; now?: number } = {}): BackfillEstimate {
  const windows = [...(opts.windows ?? [7, 14, 30])].sort((a, b) => a - b);
  const now = opts.now ?? Date.now();
  const perSessionUsd = analysisCostPerSession(opts.claudeModel);
  const since = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const queued = new Set((store.db.prepare(
    `SELECT json_extract(payload, '$.sessionId') AS id FROM jobs WHERE kind = 'analyze' AND status IN ('pending', 'running')`,
  ).all() as Array<{ id: string }>).map((r) => r.id));

  const oldest = since(windows.at(-1) ?? 0);
  const candidates = store.listSessions()
    .filter((s) => s.endedAt >= oldest && s.status !== 'analyzed' && !queued.has(s.id))
    .filter((s) => !computeSignals(store.getEvents(s.id)).trivial);

  const options = windows.map((days) => {
    const cutoff = since(days);
    const inWindow = candidates.filter((s) => s.endedAt >= cutoff);
    const claudeSessions = inWindow.filter((s) => s.agent === 'claude-code').length;
    const costUsd = claudeSessions * perSessionUsd;
    const usage = usageUsd(store, cutoff).usd;
    return {
      days, sessionIds: inWindow.map((s) => s.id), claudeSessions,
      codexSessions: inWindow.filter((s) => s.agent === 'codex').length,
      costUsd, usageUsd: usage, sharePct: usage > 0 ? (costUsd / usage) * 100 : null,
    };
  });
  const largest = usageUsd(store, oldest);
  const avgSession = largest.sessions > 0 ? largest.usd / largest.sessions : 0;
  return { perSessionUsd, perSessionSharePct: avgSession > 0 ? (perSessionUsd / avgSession) * 100 : null, options };
}

export function queueBackfill(store: Store, option: BackfillOption): number {
  for (const sessionId of option.sessionIds) store.enqueue('analyze', { sessionId });
  return option.sessionIds.length;
}
