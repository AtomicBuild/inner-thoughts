import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '@inner-thoughts/store';
import { Event, Session } from '@inner-thoughts/core';
import { analysisCostPerSession, requestUsd, estimateBackfill, queueBackfill } from './backfill.js';

const NOW = Date.parse('2026-11-26T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

// Sonnet 5.5 at $2/$10 per MTok: 1M input + 100k output = $3 of usage.
function add(store: Store, id: string, opts: { ended: number; agent?: string; trivial?: boolean }) {
  const at = daysAgo(opts.ended);
  const calls = opts.trivial ? 0 : 3;
  store.upsertSession(Session.parse({ id, developer: 'dev', agent: opts.agent ?? 'claude-code', startedAt: at, endedAt: at, sourcePath: '/test' }), [
    Event.parse({ id: `${id}-u`, sessionId: id, type: 'user_message', role: 'user', timestamp: at, content: 'Fix the tests' }),
    Event.parse({ id: `${id}-a`, sessionId: id, type: 'assistant_message', role: 'assistant', timestamp: at, content: 'ok', model: 'claude-sonnet-5-5', tokensIn: 1_000_000, tokensOut: 100_000 }),
    ...Array.from({ length: calls }, (_, n) => Event.parse({ id: `${id}-c${n}`, sessionId: id, type: 'tool_call', role: 'assistant', timestamp: at, content: '', toolName: 'Bash', toolInput: '{"command":"pnpm test"}', toolUseId: `${id}-call${n}` })),
  ]);
}

describe('backfill estimate', () => {
  it('counts analyzable sessions per window, prices them and compares with Claude Code usage', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-')); dirs.push(dir);
    const store = openStore(dir);
    try {
      add(store, 'recent', { ended: 2 });
      add(store, 'trivial', { ended: 3, trivial: true });
      add(store, 'done', { ended: 4 });
      store.db.prepare(`UPDATE sessions SET status = 'analyzed' WHERE id = 'done'`).run();
      add(store, 'mid', { ended: 10 });
      add(store, 'codex', { ended: 20, agent: 'codex' });
      add(store, 'old', { ended: 40 });

      const e = estimateBackfill(store, { now: NOW });
      expect(e.perSessionUsd).toBeCloseTo(0.07);
      const [d7, d14, d30] = e.options;
      expect(d7).toMatchObject({ days: 7, sessionIds: ['recent'], claudeSessions: 1, codexSessions: 0 });
      expect(d14.sessionIds.sort()).toEqual(['mid', 'recent']);
      expect(d30).toMatchObject({ claudeSessions: 2, codexSessions: 1 });
      // 7 days: 3 Claude sessions with usage ($9), one to analyze ($0.07).
      expect(d7.usageUsd).toBeCloseTo(9);
      expect(d7.sharePct).toBeCloseTo((0.07 / 9) * 100);
      expect(e.perSessionSharePct).toBeCloseTo((0.07 / 3) * 100);

      expect(queueBackfill(store, d14)).toBe(2);
      expect(estimateBackfill(store, { now: NOW }).options[1].sessionIds).toEqual([]);
    } finally { store.close(); }
  });

  it('scales the per-session cost with the pinned model', () => {
    expect(analysisCostPerSession('sonnet')).toBeCloseTo(0.07);
    expect(analysisCostPerSession('opus')).toBeCloseTo(0.14);
    expect(analysisCostPerSession('default')).toBeCloseTo(0.07);
    expect(analysisCostPerSession('claude-haiku-5-5')).toBeCloseTo(0.0035);
  });

  it('prices a Haiku 5.5 request over 100k prompt tokens on the higher rate card', () => {
    // 100k exactly: $0.10 / $0.50 per MTok.
    expect(requestUsd('claude-haiku-5-5', { tokensIn: 100_000, tokensOut: 10_000 })).toBeCloseTo(0.01 + 0.005);
    // Over 100k, cache included: $0.50 / $2.50, cache read at 0.1x input.
    expect(requestUsd('claude-haiku-5-5', { tokensIn: 1_000, cacheRead: 200_000, tokensOut: 10_000 })).toBeCloseTo(0.0005 + 0.01 + 0.025);
    // Other models have one rate card.
    expect(requestUsd('claude-sonnet-5-5', { tokensIn: 1_000_000, tokensOut: 0 })).toBeCloseTo(2);
    expect(requestUsd('some-other-model', { tokensIn: 1 })).toBeNull();
  });
});
