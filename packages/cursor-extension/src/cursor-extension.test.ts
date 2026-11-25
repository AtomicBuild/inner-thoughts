import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { exec, parseJsonLine, resolveCli, toolPath } from './cli.js';
import { buildPrompts, runCompare, type Compare } from './compare.js';
import { Journal, type Lesson, type Overview } from './data.js';
import { compareBody, esc, lessonsBody, page, queue, reviewBody } from './html.js';

const dirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-ext-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const lesson = (o: Partial<Lesson> = {}): Lesson => ({ id: 'rec-1', assetType: 'checklist', proposedAction: 'Run tests first', learning: 'Tests caught it', approval: 'approved', feedback: null, sessionId: 'abcdef1234', title: 'Fix login', repository: '/r', startedAt: '2026-11-01T10:00:00Z', ...o });
const pending = (id: string, action = `Do ${id}`) => ({ id, assetType: 'project_rule', proposedAction: action, learning: `Because ${id}`, sessionId: 's1', title: null, repository: '/r', startedAt: '2026-11-02T10:00:00Z' });
const overview = (o: Partial<Overview> = {}): Overview => ({
  repository: '/r', scope: 'repo', lessonsInPlay: 2, totals: { sessions: 5, analyzed: 4, approved: 2, pending: 2, rejected: 0 }, pending: [pending('a'), pending('b')],
  week: { weekStart: '2026-11-02', sessions: 3, previousSessions: 1, top: [{ category: 'wrong-assumption', count: 2, previous: 0, rootCause: 'agent' }], text: '' },
  weeks: [{ weekStart: 'w1', sessions: 1, friction: 1 }, { weekStart: 'w2', sessions: 3, friction: 4 }], recent: [{ sessionId: 's1', title: 'Fix login', repository: '/r', startedAt: '2026-11-02T10:00:00Z', task: 't', learning: 'l', pending: 1 }], ...o,
});

describe('cli resolution', () => {
  it('prefers the setting, then the mcp.json entry minus its trailing mcp, then PATH', () => {
    expect(resolveCli('node /x/cli.js')).toEqual({ command: 'node', args: ['/x/cli.js'] });
    const dir = tmp();
    expect(resolveCli('', dir)).toEqual({ command: 'inner-thoughts', args: [] });
    fs.writeFileSync(path.join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { 'inner-thoughts': { command: 'npx', args: ['tsx', '/repo/index.ts', 'mcp'] }, other: { command: 'x' } } }));
    expect(resolveCli('', dir)).toEqual({ command: 'npx', args: ['tsx', '/repo/index.ts'] });
  });
  it('adds the usual tool locations to a short PATH', () => {
    const p = toolPath({ PATH: '/usr/bin' }, '/home/u');
    expect(p.split(path.delimiter)).toEqual(expect.arrayContaining(['/home/u/.local/bin', '/opt/homebrew/bin', '/usr/bin']));
  });
  it('parses the first JSON line and ignores notices before it', () => {
    expect(parseJsonLine<{ a: number }>('notice\n{"a":1}\n')).toEqual({ a: 1 });
    expect(() => parseJsonLine('garbage')).toThrow('unreadable');
  });
  it('reports a missing command and a failing one clearly', async () => {
    await expect(exec('definitely-not-a-command-xyz', [])).rejects.toThrow('was not found');
    await expect(exec(process.execPath, ['-e', 'console.error("boom");process.exit(2)'])).rejects.toThrow('boom');
    await expect(exec(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { timeoutMs: 100 })).rejects.toThrow('timed out');
  });
});

describe('Journal against a CLI', () => {
  it('passes the right arguments and parses each command', async () => {
    const dir = tmp();
    const script = path.join(dir, 'cli.mjs');
    fs.writeFileSync(script, `
const a = process.argv.slice(2);
let stdin = ''; process.stdin.on('data', (d) => (stdin += d)); process.stdin.on('end', () => {
  const out = (o) => console.log(JSON.stringify(o));
  if (a[0] === 'lessons') out({ lessons: [{ id: 'L', args: a }] });
  else if (a[0] === 'overview') out({ args: a });
  else if (a[0] === 'review') out({ args: a });
  else if (a[0] === 'compare-vote') out({ marked: JSON.parse(stdin).lessonIds.length });
  else if (a[0] === 'asset') out({ filename: 'f.md', text: 'rule' });
  else { console.error('unknown'); process.exit(1); }
});`);
    const j = new Journal({ command: process.execPath, args: [script] });
    expect((await j.lessons('/r', true))[0]).toMatchObject({ args: ['lessons', '--repo', '/r', '--json', '--include-pending'] });
    expect(await j.overview('/r', 'all')).toEqual({ args: ['overview', '--repo', '/r', '--scope', 'all', '--json'] });
    expect(await j.asset('x')).toEqual({ filename: 'f.md', text: 'rule' });
    expect(await j.vote({ winner: 'lessons', lessonIds: ['1', '2'], prompt: 'p', repository: '/r', model: 'm', usage: null })).toBe(2);
    await expect(j.feedback('x', 'completed')).rejects.toThrow('unknown');
  });
});

describe('panels', () => {
  it('escapes everything that comes from the journal', () => {
    expect(esc(`<img src=x onerror="a">'`)).toBe('&lt;img src=x onerror=&quot;a&quot;&gt;&#39;');
    const html = reviewBody({ overview: overview({ pending: [pending('a', '<script>alert(1)</script>')] }), error: null, scope: 'repo', later: [], note: null, repoName: 'r' });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });
  it('shows one recommendation at a time with the four actions and moves "later" ones to the back', () => {
    expect(queue([pending('a'), pending('b'), pending('c')], ['a']).map((p) => p.id)).toEqual(['b', 'c', 'a']);
    expect(queue([pending('a'), pending('b'), pending('c')], ['a', 'b']).map((p) => p.id)).toEqual(['c', 'a', 'b']);
    const html = reviewBody({ overview: overview(), error: null, scope: 'repo', later: ['a'], note: null, repoName: 'veyley' });
    expect(html).toContain('Do b');
    expect(html).toContain('1 of 2');
    for (const k of ['a', 'r', 'l', 'w']) expect(html).toContain(`data-key="${k}"`);
    expect(html).toContain('data-verdict="approve"');
    expect(html).toContain('2 recommendations waiting');
    expect(html).toContain('veyley');
  });
  it('handles empty, loading and error states', () => {
    const base = { error: null, scope: 'repo' as const, later: [], note: null, repoName: 'r' };
    expect(reviewBody({ ...base, overview: overview({ pending: [] }) })).toContain('Nothing waiting');
    expect(reviewBody({ ...base, overview: null })).toContain('Loading');
    expect(reviewBody({ ...base, overview: null, error: 'boom' })).toContain('boom');
    expect(lessonsBody({ lessons: [], error: null, repoName: 'r', note: null })).toContain('No approved lessons');
  });
  it('groups lessons by kind, offers copy and done only for approved ones, and shows done', () => {
    const html = lessonsBody({ repoName: 'r', error: null, note: null, lessons: [lesson(), lesson({ id: 'rec-2', feedback: 'completed' }), lesson({ id: 'rec-3', approval: 'pending', assetType: 'skill' })] });
    expect(html).toContain('3 lessons from 1 past session');
    expect(html).toContain('checklist · 2');
    expect(html).toContain('data-action="copy" data-id="rec-1"');
    expect(html).toContain('data-action="done" data-id="rec-1"');
    expect(html).toContain('in place ✓');
    expect(html).not.toContain('data-action="copy" data-id="rec-3"');
  });
  it('renders the comparison side by side and asks for a vote, then shows it', () => {
    const answer = (t: string) => ({ text: t, inputTokens: 10, outputTokens: 5, seconds: 3 });
    const c: Compare = { prompt: 'How?', lessonIds: ['1'], status: 'done', error: null, baseline: answer('plain'), withLessons: answer('with <b>lessons</b>'), vote: null, startedAt: '' };
    const html = compareBody({ compare: c, lessonsCount: 1, note: null });
    expect(html).toContain('A · without lessons');
    expect(html).toContain('B · with lessons');
    expect(html).toContain('with &lt;b&gt;lessons&lt;/b&gt;');
    expect(html).toContain('data-winner="same"');
    expect(compareBody({ compare: { ...c, vote: 'lessons' }, lessonsCount: 1, note: null })).toContain('You picked B');
    expect(compareBody({ compare: { ...c, status: 'failed', error: 'login' }, lessonsCount: 1, note: null })).toContain('The comparison failed: login');
  });
  it('wraps pages in a CSP that allows only the nonce', () => {
    const html = page('T', '<p>x</p>', 'NONCE', 'vscode-resource:');
    expect(html).toContain("script-src 'nonce-NONCE'");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/style="/);
  });
});

describe('comparison', () => {
  it('keeps the base identical and redacts the prompt', () => {
    const p = buildPrompts('use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', [lesson()]);
    expect(p.withLessons).toContain('Run tests first');
    expect(p.baseline).not.toContain('Run tests first');
    expect(p.baseline).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');
    expect(p.withLessons.startsWith(p.baseline.split('\n\nDo not use tools')[0])).toBe(true);
  });
  it('asks Cursor twice in read-only mode and reports tokens', async () => {
    const calls: string[][] = [];
    const fake = async (_c: string, args: string[]) => {
      calls.push(args);
      return { stdout: JSON.stringify({ result: ` answer ${calls.length} `, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 } }), stderr: '' };
    };
    const c = await runCompare('How do I test?', [lesson()], fake as never, 'cursor-agent');
    expect(c.status).toBe('done');
    expect(calls).toHaveLength(2);
    for (const a of calls) expect(a).toEqual(expect.arrayContaining(['-p', '--mode', 'ask', '--trust', '--output-format', 'json']));
    expect(c.baseline?.inputTokens).toBe(105);
    expect(c.baseline?.text).toMatch(/^answer \d$/);
    expect(c.lessonIds).toEqual(['rec-1']);
  });
  it('fails cleanly when Cursor errors', async () => {
    const bad = async () => ({ stdout: JSON.stringify({ is_error: true, result: 'not logged in' }), stderr: '' });
    const c = await runCompare('x', [lesson()], bad as never, 'cursor-agent');
    expect(c.status).toBe('failed');
    expect(c.error).toContain('not logged in');
  });
});
