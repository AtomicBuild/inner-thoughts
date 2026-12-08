import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Event, Session } from '@inner-thoughts/core';
import { openStore } from '@inner-thoughts/store';
import { analyzeSession } from './pipeline.js';
import { buildDigest } from './digest.js';
import { computeSignals } from './signals.js';
import type { LlmRunner } from './runner.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const at = '2026-11-20T10:00:00.000Z';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-')); dirs.push(dir);
  const store = openStore(dir);
  store.upsertSession(Session.parse({ id: 's', developer: 'dev', agent: 'claude-code', repository: '/repo', startedAt: at, endedAt: at, sourcePath: '/t' }), [
    Event.parse({ id: 'u', sessionId: 's', type: 'user_message', role: 'user', timestamp: at, content: 'Fix the tests' }),
    ...[0, 1, 2].map((n) => Event.parse({ id: `c${n}`, sessionId: 's', type: 'tool_call', role: 'assistant', timestamp: at, content: '', toolName: 'Bash', toolInput: '{"command":"pnpm test"}', toolUseId: `t${n}` })),
  ]);
  return store;
}
const runner: LlmRunner = {
  kind: 'fake',
  complete: async (req) => ({ model: 'fake', tokensIn: 1, tokensOut: 1, costUsd: 0.01,
    json: (req.schema as { required: string[] }).required.includes('observations')
      ? { observations: [] }
      : { task: 't', successes: [], friction: [], improvements: [], learning: 'L', suggested_action: null, recommendations: [{ proposed_action: 'Do X', asset_type: 'project_rule' }] } }),
};

describe('analyzeSession', () => {
  it('without a runner stores nothing: the entry, approvals and status survive', async () => {
    const store = setup();
    try {
      await analyzeSession(store, 's', { runner });
      const rec = store.getJournal('s')!.recommendations[0];
      store.updateRecommendation(rec.id, { approval: 'approved' });
      await analyzeSession(store, 's', { runner: null }); // --signals-only, or consent off
      expect(store.getJournal('s')!.recommendations[0].approval).toBe('approved');
      expect(store.listLessons({ repository: '/repo' })).toHaveLength(1);
    } finally { store.close(); }
  });

  it('without a runner leaves a new session queued for a real analysis', async () => {
    const store = setup();
    try {
      await analyzeSession(store, 's', { runner: null });
      expect(store.getSession('s')!.status).toBe('captured');
    } finally { store.close(); }
  });
});

describe('buildDigest', () => {
  it('never exceeds its budget, keeping the start and the end', () => {
    const events = Array.from({ length: 80 }, (_, i) => Event.parse({ id: `u${i}`, sessionId: 's', type: 'user_message', role: 'user', timestamp: at, content: `${i === 0 ? 'FIRST ' : i === 79 ? 'LAST ' : ''}${'x'.repeat(2400)}` }));
    const session = Session.parse({ id: 's', developer: 'dev', agent: 'claude-code', startedAt: at, endedAt: at, sourcePath: '/t' });
    const d = buildDigest(session, events, computeSignals(events));
    expect(d.text.length).toBeLessThanOrEqual(110_000);
    expect(d.text).toContain('FIRST');
    expect(d.text).toContain('LAST');
    expect(d.truncated).toBe(true);
  });
});
