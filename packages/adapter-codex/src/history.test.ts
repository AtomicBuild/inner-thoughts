// Newer Codex versions keep sessions in SQLite (state_<n>.sqlite catalogues
// threads, thread_history_<n>.sqlite holds their items). These fixtures create
// the columns the importer reads.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { NormalizedSession } from '@inner-thoughts/core';
import { discoverSessions, parseSession } from './index.js';

interface Thread {
  id: string;
  title?: string;
  name?: string | null;
  source?: string;
  model?: string | null;
}
interface Item {
  thread: string;
  turn?: string;
  id: string;
  ordinal: number;
  at: number; // seconds after the fixture start
  done?: number;
  item: unknown;
}

const T0 = Date.parse('2026-11-01T10:00:00.000Z');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function codexHome(threads: Thread[], items: Item[], version = 1): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-history-'));
  dirs.push(home);
  const state = new Database(path.join(home, `state_${version}.sqlite`));
  state.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, title TEXT NOT NULL, name TEXT,
    cli_version TEXT NOT NULL DEFAULT '', model TEXT, git_branch TEXT, source TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_at_ms INTEGER, updated_at_ms INTEGER)`);
  const insertThread = state.prepare(`INSERT INTO threads VALUES (?, '/work/app', ?, ?, '2.0', ?, 'main', ?, ?, ?, ?, ?)`);
  for (const t of threads) {
    insertThread.run(t.id, t.title ?? '', t.name ?? null, t.model === undefined ? 'gpt-model' : t.model, t.source ?? 'cli',
      T0 / 1000, T0 / 1000, T0, T0);
  }
  state.close();
  const history = new Database(path.join(home, `thread_history_${version}.sqlite`));
  history.exec(`CREATE TABLE thread_items (thread_id TEXT, turn_id TEXT, item_id TEXT, rollout_ordinal INTEGER,
    updated_at_ordinal INTEGER, created_at_ms INTEGER, started_at_ms INTEGER, completed_at_ms INTEGER, item_json TEXT)`);
  const insertItem = history.prepare('INSERT INTO thread_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (const i of items) {
    const at = T0 + i.at * 1000;
    insertItem.run(i.thread, i.turn ?? 'turn1', i.id, i.ordinal, i.ordinal, at, at,
      i.done === undefined ? at : T0 + i.done * 1000, typeof i.item === 'string' ? i.item : JSON.stringify(i.item));
  }
  history.close();
  return home;
}

const user = (thread: string, id: string, ordinal: number, text: string): Item =>
  ({ thread, id, ordinal, at: ordinal, item: { type: 'userMessage', content: [{ type: 'text', text }] } });
const agent = (thread: string, id: string, ordinal: number, text: string, phase?: string): Item =>
  ({ thread, id, ordinal, at: ordinal, item: { type: 'agentMessage', text, phase } });

function parseOnly(home: string) {
  const sources = discoverSessions(home);
  expect(sources).toHaveLength(1);
  return parseSession(sources[0]);
}

describe('Codex history discovery', () => {
  it('imports catalogued threads that have items, from the newest database version', () => {
    const home = codexHome([{ id: 't1' }, { id: 'empty' }], [user('t1', 'i1', 1, 'Fix login'), user('orphan', 'i1', 1, 'Deleted')], 3);
    // An older, superseded pair of databases must be ignored.
    fs.copyFileSync(path.join(home, 'state_3.sqlite'), path.join(home, 'state_2.sqlite'));
    fs.writeFileSync(path.join(home, 'thread_history_2.sqlite'), 'not a database');
    expect(discoverSessions(home).map((s) => s.sessionId)).toEqual(['t1']);
  });

  it('prefers a rollout file over the history copy of the same session', () => {
    const home = codexHome([{ id: 's1' }], [user('s1', 'i1', 1, 'From history')]);
    const rollout = path.join(home, 'sessions', 'rollout.jsonl');
    fs.mkdirSync(path.dirname(rollout), { recursive: true });
    fs.writeFileSync(rollout, [
      { type: 'session_meta', timestamp: '2026-11-01T10:00:00.000Z', payload: { id: 's1', cwd: '/work/app' } },
      { type: 'response_item', timestamp: '2026-11-01T10:00:01.000Z', payload: { type: 'message', id: 'm1', role: 'user', content: [{ type: 'input_text', text: 'From rollout' }] } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const sources = discoverSessions(home);
    expect(sources).toHaveLength(1);
    expect(parseSession(sources[0])!.session.title).toBe('From rollout');
  });

  it('changes the fingerprint when a thread gains items, and keeps it stable otherwise', () => {
    const before = codexHome([{ id: 't1' }], [user('t1', 'i1', 1, 'Fix login')]);
    const same = codexHome([{ id: 't1' }], [user('t1', 'i1', 1, 'Fix login')]);
    const grown = codexHome([{ id: 't1' }], [user('t1', 'i1', 1, 'Fix login'), agent('t1', 'i2', 2, 'Done')]);
    const fp = (home: string) => (discoverSessions(home)[0] as { fingerprint?: string }).fingerprint;
    expect(fp(before)).toMatch(/^codex-history-v1:/);
    expect(fp(same)).toBe(fp(before));
    expect(fp(grown)).not.toBe(fp(before));
  });
});

describe('Codex history parser', () => {
  it('normalizes thread metadata into a valid session', () => {
    const parsed = parseOnly(codexHome([{ id: 't1', title: 'Catalogue title' }], [user('t1', 'i1', 1, 'Fix login'), agent('t1', 'i2', 2, 'Fixed')]))!;
    expect(NormalizedSession.safeParse(parsed).success).toBe(true);
    expect(parsed.session).toMatchObject({
      id: 't1', agent: 'codex', repository: '/work/app', agentVersion: '2.0', model: 'gpt-model', gitBranch: 'main',
      title: 'Catalogue title', startedAt: '2026-11-01T10:00:00.000Z', endedAt: '2026-11-01T10:00:02.000Z', status: 'captured',
    });
    expect(parsed.events.map((e) => e.type)).toEqual(['user_message', 'assistant_message']);
  });

  it('takes the title from the thread name, then the catalogue title, then the first prompt', () => {
    const items = [user('t1', 'i1', 1, 'First prompt')];
    expect(parseOnly(codexHome([{ id: 't1', name: 'Renamed', title: 'Catalogue' }], items))!.session.title).toBe('Renamed');
    expect(parseOnly(codexHome([{ id: 't1', title: 'Catalogue' }], items))!.session.title).toBe('Catalogue');
    expect(parseOnly(codexHome([{ id: 't1' }], items))!.session.title).toBe('First prompt');
  });

  it('turns commands into a linked call and result, flagging non-zero exits', () => {
    const parsed = parseOnly(codexHome([{ id: 't1' }], [
      user('t1', 'i1', 1, 'Run the tests'),
      { thread: 't1', id: 'c1', ordinal: 2, at: 2, done: 5, item: { type: 'commandExecution', command: 'pnpm test', cwd: '/work/app', aggregatedOutput: '2 failed', exitCode: 1, status: 'completed' } },
      { thread: 't1', id: 'c2', ordinal: 3, at: 6, item: { type: 'commandExecution', command: 'ls', aggregatedOutput: 'ok', exitCode: 0, status: 'completed' } },
    ]))!;
    const [call, result] = parsed.events.filter((e) => e.toolUseId?.endsWith(':c1'));
    expect(call).toMatchObject({ type: 'tool_call', toolName: 'exec_command', toolInput: '{"cmd":"pnpm test","workdir":"/work/app"}' });
    expect(result).toMatchObject({ type: 'tool_result', parentId: call.id, content: '2 failed', isError: true, timestamp: '2026-11-01T10:00:05.000Z' });
    expect(parsed.events.find((e) => e.type === 'tool_result' && e.toolUseId?.endsWith(':c2'))!.isError).toBe(false);
  });

  it('records tool calls still in progress without a result', () => {
    const parsed = parseOnly(codexHome([{ id: 't1' }], [
      user('t1', 'i1', 1, 'Edit'),
      { thread: 't1', id: 'p1', ordinal: 2, at: 2, item: { type: 'fileChange', changes: [], status: 'inProgress' } },
    ]))!;
    expect(parsed.events.filter((e) => e.toolName === 'apply_patch').map((e) => e.type)).toEqual(['tool_call']);
  });

  it('marks failed, declined and erroring tools as errors', () => {
    const parsed = parseOnly(codexHome([{ id: 't1' }], [
      user('t1', 'i1', 1, 'Go'),
      { thread: 't1', id: 'f1', ordinal: 2, at: 2, item: { type: 'fileChange', changes: [], status: 'declined' } },
      { thread: 't1', id: 'm1', ordinal: 3, at: 3, item: { type: 'mcpToolCall', server: 'docs', tool: 'search', arguments: { q: 'x' }, error: { message: 'timeout' }, status: 'completed' } },
      { thread: 't1', id: 'm2', ordinal: 4, at: 4, item: { type: 'mcpToolCall', server: 'docs', tool: 'read', result: { content: [{ type: 'text', text: 'page' }] }, status: 'completed' } },
    ]))!;
    const results = parsed.events.filter((e) => e.type === 'tool_result');
    expect(results.map((e) => [e.toolName, e.isError])).toEqual([['apply_patch', true], ['docs.search', true], ['docs.read', false]]);
    expect(results[2].content).toBe('page');
  });

  it('drops reasoning, analysis-phase messages and malformed rows', () => {
    const parsed = parseOnly(codexHome([{ id: 't1' }], [
      user('t1', 'i1', 1, 'Fix it'),
      { thread: 't1', id: 'r1', ordinal: 2, at: 2, item: { type: 'reasoning', summary: ['secret reasoning'] } },
      agent('t1', 'i3', 3, 'thinking aloud', 'analysis'),
      { thread: 't1', id: 'bad', ordinal: 4, at: 4, item: '{not json' },
      agent('t1', 'i5', 5, 'Done'),
    ]))!;
    expect(parsed.events.map((e) => e.content)).toEqual(['Fix it', 'Done']);
    expect(JSON.stringify(parsed)).not.toMatch(/secret reasoning|thinking aloud/);
  });

  it('warns about unreadable history items', () => {
    const home = codexHome([{ id: 't1' }], [
      user('t1', 'i1', 1, 'Fix it'),
      { thread: 't1', id: 'bad', ordinal: 2, at: 2, item: '{not json' },
    ]);
    const warnings: string[] = [];
    parseSession(discoverSessions(home)[0], (m) => warnings.push(m));
    expect(warnings).toEqual(['Codex session t1: 1 unreadable history item(s) skipped']);
  });

  it('marks subagent threads as sidechains', () => {
    const parsed = parseOnly(codexHome([{ id: 't1', source: 'subagent' }], [user('t1', 'i1', 1, 'Sub task')]))!;
    expect(parsed.events[0]).toMatchObject({ isSidechain: true, agentId: 't1' });
  });

  it('does not import threads containing only setup messages', () => {
    expect(parseOnly(codexHome([{ id: 't1' }], [user('t1', 'i1', 1, '<environment_context>cwd</environment_context>')]))).toBeNull();
  });
});
