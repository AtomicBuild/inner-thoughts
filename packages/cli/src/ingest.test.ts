import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '@inner-thoughts/store';
import { JournalEntry, Observation, Recommendation } from '@inner-thoughts/core';
import { ingest } from './ingest.js';

const claudeFixtures = path.join(import.meta.dirname, '..', '..', 'adapter-claude-code', 'src', '__fixtures__', 'projects');
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function tmp(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
function store() {
  const s = openStore(tmp('ingest-store-'));
  stores.push(s);
  return s;
}

describe('ingest', () => {
  it('still imports Claude Code sessions when Codex discovery fails', () => {
    const codexHome = tmp('codex-broken-');
    fs.writeFileSync(path.join(codexHome, 'sessions'), 'not a directory'); // readdir throws ENOTDIR
    const s = store();
    const r = ingest(s, { agent: 'all', baseDir: claudeFixtures, codexHome });
    expect(r.ingested).toBe(1);
    expect(s.hasSession('s1')).toBe(true);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^Codex sessions skipped: /);
  });

  it('queues nothing when the caller passes no analysis window', () => {
    const s = store();
    const r = ingest(s, { baseDir: claudeFixtures });
    expect(r.ingested).toBe(1);
    expect(r.queued).toBe(0);
    expect(s.countJobs('analyze').pending).toBe(0);
  });
});

function writeRollout(file: string, firstPrompt: string, ids = { user: 'u1', assistant: 'a1' }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const at = (second: number) => `2026-11-01T10:00:0${second}.000Z`;
  const message = (id: string, role: string, type: string, text: string, second: number) =>
    ({ type: 'response_item', timestamp: at(second), payload: { type: 'message', id, role, content: [{ type, text }] } });
  fs.writeFileSync(file, [
    { type: 'session_meta', timestamp: at(0), payload: { id: 'codex-1', cwd: '/work/app', timestamp: at(0) } },
    message(ids.user, 'user', 'input_text', firstPrompt, 1),
    message(ids.assistant, 'assistant', 'output_text', 'Done', 2),
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function codexRollout(firstPrompt: string) {
  const home = tmp('codex-home-');
  const file = path.join(home, 'sessions', '2026', '11', '01', 'rollout.jsonl');
  writeRollout(file, firstPrompt);
  return { home, file };
}

// A journal entry and an approved lesson citing the session's current events.
function analyzeWithEvidence(s: Store, sessionId: string) {
  const evidence = s.getEvents(sessionId).map((e) => e.id);
  const journal = JournalEntry.parse({ id: 'j1', sessionId, task: 'Fix login', successes: [{ text: 'Fixed', evidence }],
    friction: [], improvements: [], learning: 'Check first' });
  s.saveAnalysis(sessionId, {
    observations: [Observation.parse({ id: 'o1', sessionId, category: 'effective-practice', description: 'Ran tests', evidence, confidence: 0.9 })],
    journal,
    recommendations: [Recommendation.parse({ id: 'r1', journalEntryId: 'j1', proposedAction: 'Run tests first', assetType: 'checklist', approval: 'approved' })],
    runs: [],
  });
}

describe('ingest of Codex sessions', () => {
  it('imports a rollout once and skips it until the file changes', () => {
    const { home, file } = codexRollout('Fix login');
    const s = store();
    expect(ingest(s, { agent: 'codex', codexHome: home })).toMatchObject({ discovered: 1, ingested: 1, skipped: 0 });
    expect(s.getSession('codex-1')).toMatchObject({ agent: 'codex', title: 'Fix login', sourcePath: file });
    expect(s.getCheckpoint(file)).not.toBeNull();
    expect(ingest(s, { agent: 'codex', codexHome: home })).toMatchObject({ ingested: 0, skipped: 1 });
    fs.appendFileSync(file, JSON.stringify({ type: 'response_item', timestamp: '2026-11-01T10:00:03.000Z',
      payload: { type: 'message', id: 'u2', role: 'user', content: [{ type: 'input_text', text: 'Thanks' }] } }) + '\n');
    expect(ingest(s, { agent: 'codex', codexHome: home })).toMatchObject({ ingested: 1, skipped: 0 });
  });

  it('warns when new event ids orphan journal evidence, and keeps the journal and approved lessons', () => {
    const { home, file } = codexRollout('Fix login');
    const s = store();
    ingest(s, { agent: 'codex', codexHome: home });
    analyzeWithEvidence(s, 'codex-1');
    writeRollout(file, 'Fix login', { user: 'u1-migrated', assistant: 'a1-migrated' }); // same session, new event ids
    const r = ingest(s, { agent: 'codex', codexHome: home });
    expect(r.ingested).toBe(1);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^session codex-1: 2 journal evidence link\(s\) no longer match/);
    expect(s.getEvents('codex-1').map((e) => e.id)).toEqual(['codex:codex-1:u1-migrated', 'codex:codex-1:a1-migrated']);
    expect(s.getJournal('codex-1')!.recommendations).toMatchObject([{ id: 'r1', approval: 'approved' }]);
  });

  it('does not warn when a session grows and its existing event ids stay the same', () => {
    const { home, file } = codexRollout('Fix login');
    const s = store();
    ingest(s, { agent: 'codex', codexHome: home });
    analyzeWithEvidence(s, 'codex-1');
    fs.appendFileSync(file, JSON.stringify({ type: 'response_item', timestamp: '2026-11-01T10:00:03.000Z',
      payload: { type: 'message', id: 'u2', role: 'user', content: [{ type: 'input_text', text: 'Thanks' }] } }) + '\n');
    const r = ingest(s, { agent: 'codex', codexHome: home });
    expect(r.ingested).toBe(1);
    expect(r.warnings).toEqual([]);
  });

  it('reports unreadable Codex lines as an import warning', () => {
    const { home, file } = codexRollout('Fix login');
    fs.appendFileSync(file, 'garbage\n');
    const r = ingest(store(), { agent: 'codex', codexHome: home });
    expect(r.ingested).toBe(1);
    expect(r.warnings).toEqual(['Codex session codex-1: 1 unreadable line(s) skipped']);
  });

  it('redacts the full first prompt before cutting it to the title length', () => {
    const secret = 'sk-proj-' + 'A1b2'.repeat(12);
    const { home } = codexRollout(`${'x'.repeat(110)} ${secret} and more`);
    const s = store();
    expect(ingest(s, { agent: 'codex', codexHome: home }).redactions).toBeGreaterThan(0);
    const title = s.getSession('codex-1')!.title!;
    expect(title).toHaveLength(120);
    expect(title).not.toContain('sk-proj');
    expect(title).not.toContain('A1b2');
  });
});
