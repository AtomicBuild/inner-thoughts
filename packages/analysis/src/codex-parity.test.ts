import { describe, expect, it } from 'vitest';
import { Event, Session } from '@inner-thoughts/core';
import { computeSignals } from './signals.js';
import { buildDigest } from './digest.js';
import { compareLessons } from './compare.js';
import type { Lesson } from '@inner-thoughts/store';

const event = (fields: Partial<Event>) => Event.parse({ id: 'e1', sessionId: 's', timestamp: '2026-11-01T10:00:00Z', type: 'tool_call', role: 'assistant', content: '', ...fields });
const session = Session.parse({ id: 's', developer: 'dev', agent: 'codex', startedAt: '2026-11-01T10:00:00Z', endedAt: '2026-11-01T10:00:00Z', sourcePath: '/test' });

describe('Codex analysis parity', () => {
  it.each(['exec_command', 'functions.exec_command', 'shell_command', 'Bash'])('counts tests and failures from %s', (toolName) => {
    const events = [event({ toolName, toolInput: JSON.stringify({ cmd: 'pnpm test', command: 'pnpm test' }), toolUseId: 'c' }),
      event({ id: 'r', type: 'tool_result', role: 'user', toolUseId: 'c', content: '2 failed', isError: true })];
    expect(computeSignals(events)).toMatchObject({ testsRun: 1, testsFailed: 1 });
    expect(buildDigest(session, events, computeSignals(events)).text).toContain('$ pnpm test');
  });

  it('recognizes raw patches, renames, and preserves patch evidence instead of skipping a short editing session', () => {
    const events = [event({ toolName: 'apply_patch', toolInput: '*** Begin Patch\n*** Update File: old.ts\n*** Move to: new.ts\n@@\n-old\n+fixed\n*** Delete File: unused.ts\n*** End Patch' })];
    const signals = computeSignals(events);
    expect(signals.filesChanged).toEqual(['new.ts', 'old.ts', 'unused.ts']);
    expect(signals.trivial).toBe(false);
    expect(buildDigest(session, events, signals).text).toContain('+fixed');
  });

  it('recognizes SQLite changes and plans, structured rejection text, and unknown usage', () => {
    const events = [event({ toolName: 'apply_patch', toolInput: JSON.stringify({ changes: [{ path: 'a.ts', kind: { move_path: 'b.ts' } }] }) }),
      event({ id: 'p', type: 'assistant_message', toolName: 'plan', content: 'Check tests first' }),
      event({ id: 'r', type: 'tool_result', role: 'user', isError: true, content: '{"status":"rejected"}' })];
    const signals = computeSignals(events);
    expect(signals).toMatchObject({ filesChanged: ['a.ts', 'b.ts'], usedPlanMode: true, rejectedToolCalls: 1, tokenUsageKnown: false });
    expect(buildDigest(session, events, signals).text).toContain('unknown (not reported by source)');
    expect(computeSignals([event({ toolName: 'functions.update_plan' })]).usedPlanMode).toBe(true);
    expect(computeSignals([event({ tokensIn: 0, tokensOut: 0 })]).tokenUsageKnown).toBe(true);
  });

  it('retains standalone subagent evidence while excluding child messages from parent developer turns', () => {
    const child = event({ type: 'user_message', role: 'user', content: 'Investigate the regression', isSidechain: true, agentId: 'child' });
    expect(computeSignals([child]).userTurns).toBe(1);
    expect(buildDigest(session, [child], computeSignals([child])).text).toContain('Investigate the regression');
    const parent = event({ id: 'parent', type: 'user_message', role: 'user', content: 'Fix it' });
    expect(computeSignals([parent, child])).toMatchObject({ userTurns: 1, subagents: 1 });
  });
});

it('compares the same prompt with isolated lesson context and reports both resolved models', async () => {
  const requests: Array<{ system: string; user: string }> = [];
  const result = await compareLessons({ kind: 'fake', complete: async (request) => {
    requests.push(request);
    return { json: { answer: request.system.includes('Check the boundary') ? 'B' : 'A' }, model: 'configured', tokensIn: 5, tokensOut: 2, costUsd: null };
  } }, 'How should I fix it?', [{ id: 'lesson1', proposedAction: 'Check the boundary', learning: 'Off-by-one bugs recur' } as Lesson]);
  expect(requests.map((r) => r.user)).toEqual(['How should I fix it?', 'How should I fix it?']);
  expect(requests[0].system).not.toContain('Check the boundary');
  expect(result).toMatchObject({ baseline: 'A', withLessons: 'B', lessonIds: ['lesson1'], tokensIn: 10, costUsd: null });
});
