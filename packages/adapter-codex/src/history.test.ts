import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverSessions, parseSession } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const start = Date.parse('2026-11-01T10:00:00Z');
function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-history-')); dirs.push(home);
  const state = new Database(path.join(home, 'state_5.sqlite'));
  state.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, name TEXT, source TEXT, created_at INTEGER, updated_at INTEGER, model TEXT)');
  state.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('s1', '/work/app', 'Catalog title', 'Renamed session', 'cli', start / 1000, start / 1000 + 10, 'test-model');
  state.close();
  const history = new Database(path.join(home, 'thread_history_1.sqlite'));
  history.exec('CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER, updated_at_ordinal INTEGER, created_at_ms INTEGER, started_at_ms INTEGER, completed_at_ms INTEGER, item_json TEXT)');
  history.close();
  let ordinal = 0;
  const add = (item: object, second: number, thread = 's1') => {
    const db = new Database(path.join(home, 'thread_history_1.sqlite'));
    const n = ++ordinal;
    db.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(thread, 'turn', `i${n}`, n, n, start + second * 1000, start + second * 1000, start + second * 1000, JSON.stringify(item));
    db.close();
  };
  const rollout = (records: object[]) => {
    fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(home, 'sessions', 's1.jsonl'), records.map((r) => JSON.stringify(r)).join('\n'));
  };
  return { home, add, rollout };
}

describe('SQLite history', () => {
  it('reads catalogued history only, preserves tool results/plans and reports unknown types without reasoning', () => {
    const f = fixture();
    f.add({ type: 'userMessage', content: [{ type: 'text', text: 'Fix tests' }] }, 1);
    f.add({ type: 'commandExecution', command: 'pnpm test', cwd: '/work/app', aggregatedOutput: '1 failed', exitCode: 1, status: 'completed' }, 2);
    f.add({ type: 'fileChange', changes: [{ path: 'a.ts', diff: '+fix' }], status: 'completed' }, 3);
    f.add({ type: 'plan', text: 'Run tests again' }, 4);
    f.add({ type: 'reasoning', text: 'private reasoning' }, 5);
    f.add({ type: 'futureTool', text: 'secret unknown content' }, 6);
    f.add({ type: 'agentMessage', text: 'orphaned' }, 7, 'deleted');
    const warnings: string[] = [];
    const sources = discoverSessions(f.home);
    expect(sources).toHaveLength(1);
    const result = parseSession(sources[0], (m) => warnings.push(m))!;
    expect(result.session.title).toBe('Renamed session');
    expect(result.events.filter((e) => e.type === 'tool_result').map((e) => e.isError)).toEqual([true, false]);
    expect(result.events.some((e) => e.toolName === 'plan')).toBe(true);
    expect(result.events.every((e) => e.tokensIn === null)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/private reasoning|secret unknown content|orphaned/);
    expect(warnings).toEqual(['Codex history skipped an unsupported item type: futureTool']);
  });

  it('combines rollout evidence and newer history without duplicating overlap; metadata changes invalidate checkpoints', () => {
    const f = fixture();
    f.rollout([
      { type: 'session_meta', timestamp: new Date(start).toISOString(), payload: { id: 's1', cwd: '/work/app' } },
      { type: 'response_item', timestamp: new Date(start + 1000).toISOString(), payload: { type: 'message', role: 'user', content: 'Fix tests' } },
    ]);
    f.add({ type: 'userMessage', content: 'Fix tests' }, 1);
    f.add({ type: 'agentMessage', text: 'New database answer' }, 2);
    const before = discoverSessions(f.home)[0];
    const result = parseSession(before)!;
    expect(result.events.map((e) => e.content)).toEqual(['Fix tests', 'New database answer']);
    expect(result.session.title).toBe('Renamed session');
    f.add({ type: 'agentMessage', text: 'Continuation' }, 3);
    expect(discoverSessions(f.home)[0].fingerprint).not.toBe(before.fingerprint);
  });

  it('continues importing rollouts when SQLite has an unsupported schema', () => {
    const f = fixture();
    f.rollout([{ type: 'session_meta', payload: { id: 's1' } }]);
    const db = new Database(path.join(f.home, 'thread_history_1.sqlite'));
    db.exec('DROP TABLE thread_items'); db.close();
    const warnings: string[] = [];
    expect(discoverSessions(f.home, (m) => warnings.push(m))).toHaveLength(1);
    expect(warnings[0]).toContain('JSONL import will continue');
  });

  it('links a result after migration to the existing rollout command instead of duplicating the call', () => {
    const f = fixture();
    f.rollout([
      { type: 'session_meta', timestamp: new Date(start).toISOString(), payload: { id: 's1', cwd: '/work/app' } },
      { type: 'response_item', timestamp: new Date(start + 1000).toISOString(), payload: { type: 'message', role: 'user', content: 'Run tests' } },
      { type: 'response_item', timestamp: new Date(start + 2000).toISOString(), payload: { type: 'function_call', call_id: 'cmd1', name: 'exec_command', arguments: '{"cmd":"pnpm test"}' } },
    ]);
    f.add({ type: 'userMessage', content: 'Run tests' }, 1);
    f.add({ type: 'commandExecution', command: 'pnpm test', cwd: '/work/app', aggregatedOutput: 'passed', exitCode: 0, status: 'completed' }, 2);
    const db = new Database(path.join(f.home, 'thread_history_1.sqlite'));
    db.prepare('UPDATE thread_items SET completed_at_ms = ? WHERE item_id = ?').run(start + 3000, 'i2');
    db.close();
    const events = parseSession(discoverSessions(f.home)[0])!.events;
    expect(events.filter((e) => e.type === 'tool_call')).toHaveLength(1);
    expect(events.find((e) => e.type === 'tool_result')).toMatchObject({ toolUseId: 'cmd1', parentId: 'codex:s1:call:cmd1' });
  });
});
