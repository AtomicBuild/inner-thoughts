import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '@inner-thoughts/store';
import { ingest } from './ingest.js';

const FIXTURE = path.resolve(import.meta.dirname, '../../adapter-claude-code/src/__fixtures__/projects/-Users-dev-app/s1.jsonl');
let dir = '';
let projects = '';
let store: Store;

// The fixture session, moved to yesterday so it falls in the analysis window.
function writeSession(id: string, opts: { minutesAgo: number; extraLine?: string }) {
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  let text = fs.readFileSync(FIXTURE, 'utf8').replaceAll('2026-10-01T', `${day}T`).replaceAll('"s1"', `"${id}"`);
  if (opts.extraLine) text = text.replace('{"type":"ai-title"', `${opts.extraLine}\n{"type":"ai-title"`);
  const file = path.join(projects, '-Users-dev-app', `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  const t = new Date(Date.now() - opts.minutesAgo * 60_000);
  fs.utimesSync(file, t, t);
}
const jobs = () => store.db.prepare(`SELECT payload FROM jobs ORDER BY id`).all().map((r: any) => JSON.parse(r.payload));
const run = (extra: Parameters<typeof ingest>[1] = {}) => ingest(store, { agent: 'claude-code', baseDir: projects, autoAnalyzeDays: 7, ...extra });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-'));
  projects = path.join(dir, 'projects');
  store = openStore(path.join(dir, 'home'));
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('ingest', () => {
  it('waits for a session still being written, and queues it once it settles', () => {
    writeSession('live', { minutesAgo: 1 });
    expect(run().queued).toBe(0);
    expect(store.getSession('live')).not.toBeNull();
    const t = new Date(Date.now() - 30 * 60_000);
    fs.utimesSync(path.join(projects, '-Users-dev-app', 'live.jsonl'), t, t);
    // The file did not change, so this is the "skipped" path.
    expect(run().queued).toBe(1);
    expect(run().queued).toBe(0); // queued once only
  });

  it('queues a session the hook reports as ended, even if just written', () => {
    writeSession('done', { minutesAgo: 0 });
    expect(run({ sessionId: 'done', sessionEnded: true }).queued).toBe(1);
  });

  it('redoes an analysis made while the session was still running', () => {
    writeSession('grow', { minutesAgo: 30 });
    run();
    store.db.prepare(`UPDATE jobs SET status = 'done'`).run();
    store.db.prepare(`UPDATE sessions SET status = 'analyzed', analyzed_through = ended_at`).run();
    const later = new Date().toISOString();
    writeSession('grow', { minutesAgo: 0, extraLine: `{"type":"user","message":{"role":"user","content":"one more thing"},"uuid":"u9","timestamp":"${later}","sessionId":"grow"}` });
    expect(run().queued).toBe(0); // `open` while it runs: leave it
    // The hook fires after `open` already imported the longer transcript.
    fs.appendFileSync(path.join(projects, '-Users-dev-app', 'grow.jsonl'), '\n');
    expect(run({ sessionId: 'grow', sessionEnded: true }).queued).toBe(1);
    expect(jobs().at(-1)).toEqual({ sessionId: 'grow', force: true });
  });

  it('does not queue the same session twice', () => {
    writeSession('dup', { minutesAgo: 30 });
    run();
    writeSession('dup', { minutesAgo: 20, extraLine: '' });
    fs.appendFileSync(path.join(projects, '-Users-dev-app', 'dup.jsonl'), '\n');
    run();
    expect(jobs()).toHaveLength(1);
  });

  it('skips a transcript it cannot read and imports the rest', () => {
    writeSession('ok', { minutesAgo: 30 });
    fs.mkdirSync(path.join(projects, '-Users-dev-app', 'broken.jsonl')); // reading it throws EISDIR
    const r = run();
    expect(r.failed).toBe(1);
    expect(r.ingested).toBe(1);
    expect(store.getSession('ok')).not.toBeNull();
  });

  it('stores tool inputs with quoted secrets redacted', () => {
    writeSession('sec', { minutesAgo: 30, extraLine: `{"type":"assistant","message":{"model":"m","id":"msg_9","role":"assistant","content":[{"type":"tool_use","id":"toolu_9","name":"Bash","input":{"command":"export API_TOKEN=\\"abc123def456ghi789\\""}}]},"uuid":"a9","timestamp":"2026-10-01T10:00:11.000Z","sessionId":"sec"}` });
    run();
    const call = store.getEvents('sec').find((e) => e.toolUseId === 'toolu_9')!;
    expect(call.toolInput).not.toContain('abc123def456ghi789');
    expect(JSON.parse(call.toolInput!).command).toContain('[REDACTED:assignment]');
  });

  it('never queues a session that ended before analyzeSince (the backfill answer)', () => {
    writeSession('old', { minutesAgo: 30 });
    expect(run({ analyzeSince: new Date().toISOString() }).queued).toBe(0);
    expect(run({ analyzeSince: new Date().toISOString(), sessionId: 'old', sessionEnded: true }).queued).toBe(0);
    expect(jobs()).toEqual([]);
  });

  it('queues nothing without autoAnalyzeDays (analysis consent off)', () => {
    writeSession('quiet', { minutesAgo: 30 });
    expect(ingest(store, { agent: 'claude-code', baseDir: projects }).queued).toBe(0);
    expect(ingest(store, { agent: 'claude-code', baseDir: projects }).queued).toBe(0); // the settled path too
    expect(jobs()).toEqual([]);
  });
});
