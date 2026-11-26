import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NormalizedSession } from '@inner-thoughts/core';
import { discoverSessions, parseSession } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });
const record = (type: string, payload: unknown, second = 0) => ({ type, timestamp: `2026-11-01T10:00:${String(second).padStart(2, '0')}.000Z`, payload });
const meta = (id = 's1') => record('session_meta', { id, cwd: '/work/app', cli_version: '1.0', timestamp: '2026-11-01T10:00:00.000Z', git: { branch: 'main' } });
const message = (role: string, content: string, second = 1, id = `${role}-${second}`) => record('response_item', { type: 'message', id, role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: content }] }, second);
function fixture(records: unknown[], suffix = '') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-adapter-')); dirs.push(home);
  const file = path.join(home, 'sessions', '2026', '11', '01', 'rollout-filename-is-not-id.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n' + suffix);
  return { home, file, parse: () => parseSession(discoverSessions(home)[0])! };
}

describe('Codex discovery', () => {
  it('finds active and archived rollouts by metadata and imports duplicate copies once', () => {
    const { home, file } = fixture([meta(), message('user', 'Fix login')]);
    const archive = path.join(home, 'archived_sessions'); fs.mkdirSync(archive);
    fs.copyFileSync(file, path.join(archive, 'copy.jsonl'));
    fs.writeFileSync(path.join(archive, 'second.jsonl'), JSON.stringify(meta('s2')) + '\n');
    fs.writeFileSync(path.join(archive, 'unrelated.jsonl'), '{}\nnull\n');
    expect(discoverSessions(home).map((s) => s.sessionId).sort()).toEqual(['s1', 's2']);
    expect(discoverSessions(path.join(home, 'missing'))).toEqual([]);
    vi.stubEnv('CODEX_HOME', home);
    expect(discoverSessions()).toHaveLength(2);
  });

  it('keeps rollout sessions and warns when the history database has an unknown schema', () => {
    const { home } = fixture([meta(), message('user', 'Fix login')]);
    for (const name of ['state_9.sqlite', 'thread_history_1.sqlite']) new Database(path.join(home, name)).close();
    const warnings: string[] = [];
    expect(discoverSessions(home, (m) => warnings.push(m)).map((s) => s.sessionId)).toEqual(['s1']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('no such table');
  });

  it('handles large metadata headers and UTF-8 across read buffers', () => {
    const header = meta(); Object.assign(header.payload, { base_instructions: 'é'.repeat(70000) });
    const f = fixture([header, message('user', 'Fix café')]);
    expect(f.parse().session.title).toBe('Fix café');
  });
});

describe('Codex parser', () => {
  // One realistic rollout: setup and developer messages, a message mirrored as a
  // legacy event, duplicate records, a failing and a passing tool, reasoning,
  // and a truncated last line from a session still being written.
  function fullRollout() {
    const call = record('response_item', { type: 'function_call', name: 'exec_command', call_id: 'c1', arguments: '{"cmd":"pnpm test"}' }, 3);
    return fixture([
      meta(),
      record('turn_context', { model: 'codex-model' }),
      message('developer', 'private instructions'),
      message('user', '<environment_context>setup</environment_context>', 1),
      message('user', 'Fix login', 2),
      record('event_msg', { type: 'user_message', message: 'Fix login' }, 2),
      call,
      call,
      record('response_item', { type: 'function_call_output', call_id: 'c1', output: 'Process exited with code 1\nTests failed' }, 4),
      record('response_item', { type: 'reasoning', summary: [{ text: 'secret reasoning' }], encrypted_content: 'private' }, 5),
      record('response_item', { type: 'custom_tool_call', call_id: 'c2', name: 'apply_patch', input: '*** Begin Patch\n*** End Patch' }, 6),
      record('response_item', { type: 'custom_tool_call_output', call_id: 'c2', output: [{ type: 'input_text', text: '{"exit_code":0,"output":"OK"}' }] }, 7),
      message('assistant', 'Fixed', 8),
      message('assistant', 'Fixed', 8),
      record('event_msg', { type: 'agent_message', message: 'Fixed' }, 8),
      record('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ type: 'text', text: 'Fixed' }] } }, 8),
    ], '{"type":"response_item"');
  }

  it('produces a valid session with metadata from session_meta and turn_context', () => {
    const parsed = fullRollout().parse();
    expect(NormalizedSession.safeParse(parsed).success).toBe(true);
    expect(parsed.session).toMatchObject({
      id: 's1', agent: 'codex', repository: '/work/app', gitBranch: 'main', model: 'codex-model',
      agentVersion: '1.0', title: 'Fix login', endedAt: '2026-11-01T10:00:08.000Z',
    });
  });

  it('keeps one copy of mirrored and duplicated messages, with setup messages marked meta', () => {
    const { events } = fullRollout().parse();
    expect(events.filter((e) => e.type === 'user_message' && !e.isMeta)).toHaveLength(1);
    expect(events.filter((e) => e.type === 'user_message' && e.isMeta)).toHaveLength(1);
    expect(events.filter((e) => e.type === 'assistant_message')).toHaveLength(1);
  });

  it('links function and custom tool results to their calls and flags failures', () => {
    const { events } = fullRollout().parse();
    expect(events.filter((e) => e.type === 'tool_call')).toHaveLength(2);
    const results = events.filter((e) => e.type === 'tool_result');
    expect(results.map((e) => e.isError)).toEqual([true, false]);
    expect(results[0].parentId).toBe(events.find((e) => e.type === 'tool_call')!.id);
  });

  it('never includes reasoning or developer instructions', () => {
    expect(JSON.stringify(fullRollout().parse())).not.toMatch(/secret reasoning|private instructions|encrypted_content/);
  });

  it('warns about unreadable lines but not about a line still being written', () => {
    const f = fixture([meta(), message('user', 'Fix login'), 'not a record', message('assistant', 'Done', 2)], '{"type":"respo');
    const warnings: string[] = [];
    expect(parseSession(discoverSessions(f.home)[0], (m) => warnings.push(m))!.events).toHaveLength(2);
    expect(warnings).toEqual(['Codex session s1: 1 unreadable line(s) skipped']);
    const clean: string[] = [];
    parseSession(discoverSessions(fullRollout().home)[0], (m) => clean.push(m));
    expect(clean).toEqual([]);
  });

  it('produces the same event ids when parsed again', () => {
    const f = fullRollout();
    expect(f.parse().events.map((e) => e.id)).toEqual(f.parse().events.map((e) => e.id));
  });

  it('counts cumulative tokens once, subtracts cache hits, and ignores mirrored usage records', () => {
    const totals = (input: number, cached: number, output: number) => record('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } }, 4);
    const f = fixture([meta(), message('user', 'Fix it'), message('assistant', 'Done', 2),
      totals(100, 40, 10), totals(100, 40, 10), totals(250, 100, 30),
      record('token_usage_record', { response_id: 'r1', usage: { input_tokens: 150, cached_input_tokens: 60, output_tokens: 20 } }, 4),
    ]);
    const events = f.parse().events;
    expect(events.reduce((sum, e) => sum + (e.tokensIn ?? 0), 0)).toBe(150);
    expect(events.reduce((sum, e) => sum + (e.tokensCacheRead ?? 0), 0)).toBe(100);
    expect(events.reduce((sum, e) => sum + (e.tokensOut ?? 0), 0)).toBe(30);
  });

  it('supports older message events and detailed usage without cumulative counters', () => {
    const u = record('token_usage_record', { response_id: 'r1', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } }, 3);
    const f = fixture([meta(), record('event_msg', { type: 'user_message', message: 'Fix it' }, 1),
      record('event_msg', { type: 'agent_message', message: 'Done' }, 2), u, u]);
    expect(f.parse().events).toHaveLength(2);
    expect(f.parse().events[1]).toMatchObject({ tokensIn: 60, tokensCacheRead: 40, tokensOut: 10 });
  });

  it('detects structured exec failures and represents images without keeping their data', () => {
    const f = fixture([meta(), record('response_item', { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:secret' }] }, 1),
      record('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'Script completed\nOutput:\n{"status":"fulfilled","value":{"exit_code":2}}' }] }, 2)]);
    expect(f.parse().events[0].content).toBe('[image]');
    expect(f.parse().events[1].isError).toBe(true);
    expect(JSON.stringify(f.parse())).not.toContain('data:secret');
  });

  it('does not import files containing only metadata, setup or reasoning', () => {
    const f = fixture([meta(), message('user', '# AGENTS.md instructions for /work'), record('response_item', { type: 'reasoning', content: 'private' })]);
    expect(f.parse()).toBeNull();
  });
});
