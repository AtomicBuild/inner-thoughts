import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openStore, DEFAULT_CONFIG } from '@inner-thoughts/store';
import { captureCodexTurn, codexNotifyConfig } from './codex.js';
import { computeSignals, buildDigest } from '@inner-thoughts/analysis';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
it('captures only the notified thread, redacts before storage, preserves analysis evidence, and checkpoints repeated notifications', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-notify-')); dirs.push(dir);
  const home = path.join(dir, 'codex');
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  const timestamp = new Date().toISOString();
  const line = (type: string, payload: unknown) => JSON.stringify({ type, timestamp, payload });
  const secret = 'sk-proj-' + 'A1b2'.repeat(12);
  fs.writeFileSync(path.join(home, 'sessions', 's.jsonl'), [
    line('session_meta', { id: 's', cwd: '/work' }),
    line('response_item', { type: 'message', role: 'user', content: `Fix with ${secret}` }),
    line('response_item', { type: 'custom_tool_call', call_id: 'patch', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+fixed\n*** End Patch' }),
    line('response_item', { type: 'custom_tool_call_output', call_id: 'patch', output: 'Success' }),
    line('response_item', { type: 'function_call', call_id: 'test', name: 'exec_command', arguments: '{"cmd":"pnpm test"}' }),
    line('response_item', { type: 'function_call_output', call_id: 'test', output: 'Process exited with code 1\n1 failed' }),
  ].join('\n'));
  fs.writeFileSync(path.join(home, 'sessions', 'other.jsonl'), [line('session_meta', { id: 'other' }), line('response_item', { type: 'message', role: 'user', content: 'Other session' })].join('\n'));
  const store = openStore(path.join(dir, 'store'));
  try {
    const input = JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 's' });
    expect(captureCodexTurn(store, DEFAULT_CONFIG, '{}', { codexHome: home })).toBeNull();
    expect(captureCodexTurn(store, DEFAULT_CONFIG, 'null', { codexHome: home })).toBeNull();
    expect(captureCodexTurn(store, DEFAULT_CONFIG, input, { codexHome: home })).toMatchObject({ ingested: 1, queued: 0 });
    expect(store.listSessions()).toHaveLength(1);
    const events = store.getEvents('s');
    expect(JSON.stringify(events)).not.toContain(secret);
    const signals = computeSignals(events);
    expect(signals).toMatchObject({ testsRun: 1, testsFailed: 1, filesChanged: ['a.ts'], trivial: false });
    expect(buildDigest(store.getSession('s')!, events, signals).text).toContain('+fixed');
    expect(captureCodexTurn(store, DEFAULT_CONFIG, input, { codexHome: home })).toMatchObject({ skipped: 1, ingested: 0 });
    expect(store.listSessions()[0].tokenUsageKnown).toBe(0);
  } finally { store.close(); }
});

it('generates an argv-based notify entry without shell interpolation', () => {
  expect(codexNotifyConfig(['/node path/node', '/checkout path/index.js'])).toBe('notify = ["/node path/node","/checkout path/index.js","codex-notify"]');
  const sourceCommand = JSON.parse(codexNotifyConfig(['/node', '/checkout/index.ts']).slice('notify = '.length));
  expect(sourceCommand[1]).toBe('--import');
  expect(path.isAbsolute(sourceCommand[2])).toBe(true);
  expect(fs.existsSync(sourceCommand[2])).toBe(true);
});
