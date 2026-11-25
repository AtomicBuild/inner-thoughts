import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A minimal stand-in for the editor API: enough to drive activate() end to end.
const host = vi.hoisted(() => {
  const commands = new Map<string, () => unknown>();
  const panels: Array<{ id: string; html: string; send: (m: unknown) => Promise<void>; revealed: number }> = [];
  const state = { command: '', repo: '/work/veyley', clipboard: '', errors: [] as string[], status: { text: '', command: '' } };
  return { commands, panels, state };
});

vi.mock('vscode', () => ({
  StatusBarAlignment: { Left: 1 },
  ViewColumn: { Beside: 2 },
  commands: { registerCommand: (id: string, fn: () => unknown) => (host.commands.set(id, fn), { dispose() {} }), executeCommand: (id: string) => host.commands.get(id)?.() },
  workspace: {
    getConfiguration: () => ({ get: (k: string) => (k === 'command' ? host.state.command : false) }),
    get workspaceFolders() { return host.state.repo ? [{ uri: { fsPath: host.state.repo } }] : undefined; },
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  },
  window: {
    createStatusBarItem: () => ({
      set text(v: string) { host.state.status.text = v; }, get text() { return host.state.status.text; },
      set command(v: string) { host.state.status.command = v; }, get command() { return host.state.status.command; },
      tooltip: '', show() {}, hide() {}, dispose() {},
    }),
    createWebviewPanel: (id: string) => {
      let handler: (m: unknown) => unknown = () => undefined;
      const entry = { id, html: '', revealed: 0, send: async (m: unknown) => { await handler(m); await new Promise((r) => setTimeout(r, 30)); } };
      host.panels.push(entry);
      return {
        webview: { set html(v: string) { entry.html = v; }, get html() { return entry.html; }, cspSource: 'vscode-resource:', onDidReceiveMessage: (fn: (m: unknown) => unknown) => ((handler = fn), { dispose() {} }) },
        onDidDispose: () => ({ dispose() {} }),
        reveal: () => { entry.revealed++; },
      };
    },
    onDidChangeWindowState: () => ({ dispose() {} }),
    showErrorMessage: (m: string) => host.state.errors.push(m),
  },
  env: { clipboard: { writeText: async (t: string) => { host.state.clipboard = t; } } },
}));

import { activate } from './extension.js';

let dir: string;
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-wiring-'));
  const log = path.join(dir, 'calls.log');
  const script = path.join(dir, 'cli.mjs');
  // A CLI with state: two pending recommendations, one approved lesson.
  fs.writeFileSync(script, `
import * as fs from 'node:fs';
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, a.join(' ') + '\\n');
const dbf = ${JSON.stringify(path.join(dir, 'db.json'))};
const db = fs.existsSync(dbf) ? JSON.parse(fs.readFileSync(dbf, 'utf8')) : { pending: ['p1', 'p2'], approved: ['L1'] };
const save = () => fs.writeFileSync(dbf, JSON.stringify(db));
const rec = (id) => ({ id, assetType: 'checklist', proposedAction: 'Action ' + id, learning: 'Because ' + id, sessionId: 'sess1234', title: 'T', repository: '/work/veyley', startedAt: '2026-11-01T10:00:00Z' });
let stdin = ''; process.stdin.on('data', (d) => (stdin += d)); process.stdin.on('end', () => {
  const o = (x) => console.log(JSON.stringify(x));
  if (a[0] === 'overview') o({ repository: a[2], scope: a[4], lessonsInPlay: db.approved.length, totals: {}, pending: db.pending.map(rec), week: { weekStart: 'w', sessions: 2, previousSessions: 2, top: [], text: '' }, weeks: [], recent: [] });
  else if (a[0] === 'lessons') o({ lessons: db.approved.map((id) => ({ ...rec(id), approval: 'approved', feedback: null })) });
  else if (a[0] === 'review') { db.pending = db.pending.filter((x) => x !== a[1]); if (a[2] === 'approve') db.approved.push(a[1]); save(); o({ id: a[1] }); }
  else if (a[0] === 'asset') o({ filename: 'rule.md', text: 'RULE TEXT' });
  else if (a[0] === 'feedback') o({ id: a[1] });
  else if (a[0] === 'compare-vote') o({ marked: 1 });
  else process.exit(1);
});`);
  host.state.command = `${process.execPath} ${script}`;
  host.state.repo = '/work/veyley';
  host.panels.length = 0;
  host.commands.clear();
  host.state.errors.length = 0;
  (globalThis as { __log?: string }).__log = log;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (id: string) => host.commands.get(id)!();
const calls = () => fs.readFileSync((globalThis as { __log?: string }).__log!, 'utf8');

describe('extension wiring', () => {
  it('shows lessons and pending count in the status item, and opens review on click', async () => {
    activate({ subscriptions: [] } as never);
    await wait(250);
    expect(host.state.status.text).toContain('1 lesson');
    expect(host.state.status.text).toContain('2 to review');
    expect(host.state.status.command).toBe('innerThoughts.review');
  });

  it('walks the queue: later moves it back, approve calls the CLI and updates the panel and status', async () => {
    activate({ subscriptions: [] } as never);
    await run('innerThoughts.review');
    const p = host.panels.find((x) => x.id === 'innerThoughtsReview')!;
    expect(p.html).toContain('Action p1');
    await p.send({ type: 'later', id: 'p1' });
    expect(p.html).toContain('Action p2');
    expect(p.html).not.toMatch(/class="action">Action p1/);
    await p.send({ type: 'review', id: 'p2', verdict: 'approve' });
    expect(calls()).toContain('review p2 approve --json');
    expect(p.html).toContain('Approved');
    expect(p.html).toContain('Action p1');
    expect(p.html).toContain('2 lessons in play');
    await wait(150);
    expect(host.state.status.text).toContain('2 lessons');
    expect(host.state.status.text).toContain('1 to review');
  });

  it('scope toggle asks for every repository', async () => {
    activate({ subscriptions: [] } as never);
    await run('innerThoughts.review');
    await host.panels[0].send({ type: 'scope', scope: 'all' });
    expect(calls()).toContain('overview --repo /work/veyley --scope all --json');
  });

  it('copies a rule to the clipboard and marks it done', async () => {
    activate({ subscriptions: [] } as never);
    await run('innerThoughts.lessons');
    const p = host.panels.find((x) => x.id === 'innerThoughtsLessons')!;
    expect(p.html).toContain('Action L1');
    await p.send({ type: 'copy', id: 'L1' });
    expect(host.state.clipboard).toBe('RULE TEXT');
    expect(p.html).toContain('rule.md');
    await p.send({ type: 'done', id: 'L1' });
    expect(calls()).toContain('feedback L1 completed --json');
  });

  it('compares and records the vote through the CLI', async () => {
    const agent = path.join(dir, 'cursor-agent');
    fs.writeFileSync(agent, '#!/bin/sh\necho \'{"result":"an answer","usage":{"inputTokens":3,"outputTokens":2}}\'\n', { mode: 0o755 });
    process.env.CURSOR_AGENT_BIN = agent;
    try {
      activate({ subscriptions: [] } as never);
      await run('innerThoughts.compare');
      const p = host.panels.find((x) => x.id === 'innerThoughtsCompare')!;
      await p.send({ type: 'run', prompt: 'How do I test?' });
      await wait(400);
      expect(p.html).toContain('A · without lessons');
      expect(p.html).toContain('an answer');
      await p.send({ type: 'vote', winner: 'lessons' });
      expect(calls()).toContain('compare-vote');
      expect(p.html).toContain('You picked B');
      expect(p.html).toContain('1 recommendation(s) marked useful');
    } finally { delete process.env.CURSOR_AGENT_BIN; }
  });

  it('explains itself without a folder and when the CLI is missing', async () => {
    host.state.repo = '';
    activate({ subscriptions: [] } as never);
    await run('innerThoughts.review');
    expect(host.panels[0].html).toContain('Open a folder first');
    host.state.repo = '/work/veyley';
    host.state.command = 'definitely-not-installed-xyz';
    await run('innerThoughts.lessons');
    expect(host.panels.find((x) => x.id === 'innerThoughtsLessons')!.html).toContain('was not found');
  });
});
