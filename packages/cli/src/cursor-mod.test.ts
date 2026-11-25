import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Event, JournalEntry, Recommendation, Session } from '@inner-thoughts/core';
import { openStore, type Store } from '@inner-thoughts/store';
import { COMMANDS, handleRpc, installCursorMod, isCursorModInstalled, mcpConfigPath, sessionStartOutput, uninstallCursorMod } from './cursor-mod.js';

const dirs: string[] = [];
const tmp = (p: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); dirs.push(d); return d; };
let store: Store;
let oldCursorDir: string | undefined;

beforeEach(() => {
  oldCursorDir = process.env.CURSOR_CONFIG_DIR;
  store = openStore(tmp('cursor-mod-store-'));
  store.upsertSession(Session.parse({ id: 's1234567', developer: 'dev', agent: 'cursor', repository: '/work/app', title: 'Fix login', startedAt: '2026-11-01T10:00:00Z', endedAt: '2026-11-01T10:30:00Z', sourcePath: '/t' }),
    [Event.parse({ id: 'u1', sessionId: 's1234567', type: 'user_message', role: 'user', timestamp: '2026-11-01T10:00:00Z', content: 'Fix login' })]);
  store.saveAnalysis('s1234567', {
    observations: [], runs: [],
    journal: JournalEntry.parse({ id: 'j1', sessionId: 's1234567', task: 'Fix login', successes: [], friction: [], improvements: [], learning: 'Run the tests first' }),
    recommendations: [Recommendation.parse({ id: 'rec-approved', journalEntryId: 'j1', proposedAction: 'Run tests before editing', assetType: 'checklist', approval: 'approved' }),
      Recommendation.parse({ id: 'rec-waiting', journalEntryId: 'j1', proposedAction: 'Pin the Node version', assetType: 'project_rule' })],
  });
});
afterEach(() => {
  store.close();
  if (oldCursorDir === undefined) delete process.env.CURSOR_CONFIG_DIR; else process.env.CURSOR_CONFIG_DIR = oldCursorDir;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('sessionStart hook', () => {
  it('injects only approved lessons for the workspace, as one JSON object', () => {
    const out = JSON.parse(sessionStartOutput(store, JSON.stringify({ workspace_roots: ['/work/app'] }), false));
    expect(out.additional_context).toContain('Run tests before editing');
    expect(out.additional_context).not.toContain('Pin the Node version');
    expect(JSON.parse(sessionStartOutput(store, JSON.stringify({ workspace_roots: ['/work/app'] }), true)).additional_context).toContain('Pin the Node version');
  });
  it('prints {} when there are no lessons and survives bad input', () => {
    expect(sessionStartOutput(store, JSON.stringify({ workspace_roots: ['/other'] }), false)).toBe('{}');
    expect(sessionStartOutput(store, 'not json', false)).toBe('{}');
  });
});

describe('MCP server', () => {
  const call = (name: string, args: Record<string, unknown>) =>
    handleRpc(store, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) as { result: { isError?: boolean; content: Array<{ text: string }> } };

  it('handshakes, lists tools and ignores notifications', () => {
    expect((handleRpc(store, { jsonrpc: '2.0', id: 1, method: 'initialize' }) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe('inner-thoughts');
    const tools = (handleRpc(store, { jsonrpc: '2.0', id: 2, method: 'tools/list' }) as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(tools.map((t) => t.name)).toEqual(['inner_lessons', 'inner_overview', 'inner_review', 'inner_asset', 'inner_feedback']);
    expect(handleRpc(store, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  });
  it('lists lessons, approves a waiting recommendation and then serves it', () => {
    expect(JSON.parse(call('inner_lessons', { repo: '/work/app' }).result.content[0].text).lessons).toHaveLength(1);
    expect(JSON.parse(call('inner_review', { id: 'rec-wait', verdict: 'approve' }).result.content[0].text).approval).toBe('approved');
    expect(JSON.parse(call('inner_lessons', { repo: '/work/app' }).result.content[0].text).lessons).toHaveLength(2);
    expect(call('inner_asset', { id: 'rec-wait' }).result.content[0].text).toContain('Pin the Node version');
    expect(JSON.parse(call('inner_feedback', { id: 'rec-wait', value: 'completed' }).result.content[0].text).feedback).toBe('completed');
  });
  it('returns tool errors instead of throwing', () => {
    expect(call('inner_review', { id: 'nope', verdict: 'approve' }).result.isError).toBe(true);
    expect(call('inner_review', { id: 'rec-', verdict: 'approve' }).result.isError).toBe(true); // ambiguous prefix
    expect(call('inner_review', { id: 'rec-wait', verdict: 'maybe' }).result.isError).toBe(true);
    expect(call('inner_overview', {}).result.isError).toBe(true); // repo required
    expect((handleRpc(store, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'x' } }) as { error: { code: number } }).error.code).toBe(-32602);
  });
});

describe('installation under ~/.cursor', () => {
  it('adds the hook, MCP entry and commands next to existing config, and removes only its own', () => {
    const dir = tmp('cursor-home-');
    process.env.CURSOR_CONFIG_DIR = dir;
    fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({ version: 1, hooks: { sessionStart: [{ command: 'other.sh' }] } }));
    fs.writeFileSync(mcpConfigPath(), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    fs.mkdirSync(path.join(dir, 'commands'));
    fs.writeFileSync(path.join(dir, 'commands', 'inner.md'), 'my own command');

    const r = installCursorMod();
    expect(isCursorModInstalled()).toBe(true);
    expect(r.commands.map((c) => path.basename(c))).toEqual(['inner-lessons.md']); // the developer's inner.md is kept
    expect(fs.readFileSync(path.join(dir, 'commands', 'inner.md'), 'utf8')).toBe('my own command');
    installCursorMod(); // idempotent
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8'));
    expect(hooks.hooks.sessionStart).toHaveLength(2);
    const mcp = JSON.parse(fs.readFileSync(mcpConfigPath(), 'utf8'));
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['inner-thoughts', 'other']);
    expect(mcp.mcpServers['inner-thoughts'].args.at(-1)).toBe('mcp');

    uninstallCursorMod();
    expect(isCursorModInstalled()).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'hooks.json'), 'utf8')).hooks.sessionStart).toEqual([{ command: 'other.sh' }]);
    expect(Object.keys(JSON.parse(fs.readFileSync(mcpConfigPath(), 'utf8')).mcpServers)).toEqual(['other']);
    expect(fs.existsSync(path.join(dir, 'commands', 'inner-lessons.md'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'commands', 'inner.md'), 'utf8')).toBe('my own command');
    expect(Object.keys(COMMANDS)).toHaveLength(2);
    for (const option of ['Approve', 'Reject', 'Skip (later)', 'Why?']) expect(COMMANDS['inner.md']).toContain(`- ${option}`);
    expect(COMMANDS['inner.md']).toContain('never call it for Skip or Why?');
    expect(COMMANDS['inner.md']).toContain('Lição da sessão');
    expect(COMMANDS['inner.md']).toContain('may not explain this particular recommendation');
    expect(COMMANDS['inner.md']).not.toContain('the reason behind it');
  });
});
