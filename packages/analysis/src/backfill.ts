// Backfill estimate for `init`: how many past sessions each window would
// analyze, what that costs, and how it compares with the developer's own
// Claude Code usage in the same period. Plan limits are not published, so the
// share is relative to their usage (API-price equivalent), not to the plan.
import type { Store } from '@inner-thoughts/store';
import { computeSignals } from './signals.js';

// $/MTok: input, output, cache read (Anthropic API list prices, checked 2026-11-26).
// Cache writes are priced at 1.25x input, the 5-minute rate; 1-hour writes
// (Claude Code's default on a subscription) cost 2x, so usage is understated
// a little. Haiku 5.5 has a second rate card, 5x, for prompts over 100k
// tokens (input + cache read + cache write of one request): see LONG_PROMPT.
// Most specific first: the first key contained in the model id wins.
const PRICES: Array<[string, number, number, number]> = [
  ['fable-5-2', 8, 40, 0.2], ['mythos-5-2', 8, 40, 0.2], ['fable-5-1', 10, 50, 0.25], ['mythos-5-1', 10, 50, 0.25],
  ['fable', 10, 50, 1], ['mythos', 10, 50, 1],
  // Opus 4 and 4.1 (still served on Bedrock and Google Cloud) cost 3x later Opus models.
  ['opus-4-1', 15, 75, 1.5], ['opus-4-0', 15, 75, 1.5], ['opus-4-2025', 15, 75, 1.5],
  ['opus-5-5', 4, 20, 0.2], ['opus', 5, 25, 0.5],
  ['sonnet-5-5', 2, 10, 0.1], ['sonnet-5', 2, 10, 0.2], ['sonnet', 3, 15, 0.3],
  ['haiku-5-5', 0.1, 0.5, 0.01], ['haiku', 1, 5, 0.1],
];
// Models billed at a higher rate when one request's prompt exceeds the threshold.
const LONG_PROMPT: Record<string, { overTokens: number; factor: number }> = { 'haiku-5-5': { overTokens: 100_000, factor: 5 } };
const ALIASES: Record<string, string> = { sonnet: 'sonnet-5-5', opus: 'opus-5-5', haiku: 'haiku-5-5', fable: 'fable-5-2' };

// Estimated cost of observations + journal on Sonnet 5.5. The measurement
// behind this number is not recorded in the repository: docs/pilot-baseline.md
// (prompts v1, Haiku 4.5 and Sonnet 5) averaged US$ 0.27 per session.
// Record it (date, model, prompt version, sessions, min/median/max) next to that file.
export const COST_PER_SESSION_SONNET_USD = 0.07;

function priceRow(model: string) {
  const id = ALIASES[model] ?? model;
  return PRICES.find(([key]) => id.includes(key)) ?? null;
}

function price(model: string, promptTokens = 0): [number, number, number] | null {
  const row = priceRow(model);
  if (!row) return null;
  const long = LONG_PROMPT[row[0]];
  const f = long && promptTokens > long.overTokens ? long.factor : 1;
  return [row[1] * f, row[2] * f, row[3] * f];
}

// API-price equivalent of one request's tokens, in US$.
export function requestUsd(model: string, t: { tokensIn?: number | null; tokensOut?: number | null; cacheRead?: number | null; cacheCreate?: number | null }): number | null {
  const i = t.tokensIn ?? 0, o = t.tokensOut ?? 0, cr = t.cacheRead ?? 0, cw = t.cacheCreate ?? 0;
  const p = price(model, i + cr + cw);
  return p ? (i * p[0] + o * p[1] + cr * p[2] + cw * p[0] * 1.25) / 1e6 : null;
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
    // One row per request: the rate card can depend on that request's prompt size.
    `SELECT e.model AS model, e.tokens_in AS i, e.tokens_out AS o, e.tokens_cache_read AS cr, e.tokens_cache_create AS cw
     FROM events e JOIN sessions s ON s.id = e.session_id
     WHERE s.agent = 'claude-code' AND s.ended_at >= ? AND e.model IS NOT NULL`,
  ).all(since) as Array<{ model: string; i: number | null; o: number | null; cr: number | null; cw: number | null }>;
  let usd = 0;
  for (const r of rows) usd += requestUsd(r.model, { tokensIn: r.i, tokensOut: r.o, cacheRead: r.cr, cacheCreate: r.cw }) ?? 0;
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
  return option.sessionIds.filter((sessionId) => store.enqueue('analyze', { sessionId })).length;
}
