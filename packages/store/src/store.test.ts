import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Event, Session } from '@inner-thoughts/core';
import { openStore, type Store } from './store.js';

let dir = '';
let store: Store;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  store = openStore(dir);
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = '2026-11-20T10:00:00.000Z';
function addSession(id: string, repository = '/repo') {
  store.upsertSession(Session.parse({ id, developer: 'dev', agent: 'claude-code', repository, startedAt: at, endedAt: at, sourcePath: '/t' }), [
    Event.parse({ id: `${id}-u`, sessionId: id, type: 'user_message', role: 'user', timestamp: at, content: 'hi' }),
  ]);
}
const journal = (sessionId: string) => ({ id: `j-${Math.random()}`, sessionId, task: 't', successes: [], friction: [], improvements: [], learning: 'L', suggestedAction: null, editedByUser: false });
const rec = (journalEntryId: string, proposedAction: string) => ({ id: `r-${Math.random()}`, journalEntryId, proposedAction, assetType: 'project_rule' as const, approval: 'pending' as const, adoption: null, subsequentResult: null, feedback: null });

describe('job queue', () => {
  it('claims each job once and requeues interrupted ones only when they are stale', () => {
    store.enqueue('analyze', { sessionId: 'a' });
    const job = store.nextJob('analyze')!;
    expect(job.attempts).toBe(1);
    expect(store.nextJob('analyze')).toBeNull(); // claimed: nobody else gets it

    expect(store.recoverStaleJobs('analyze', 15, 3)).toBe(0); // fresh: may still be running elsewhere
    store.db.prepare(`UPDATE jobs SET updated_at = datetime('now', '-20 minutes')`).run();
    expect(store.recoverStaleJobs('analyze', 15, 3)).toBe(1);
    expect(store.nextJob('analyze')?.id).toBe(job.id);
  });

  it('fails a job interrupted too many times instead of looping', () => {
    store.enqueue('analyze', { sessionId: 'a' });
    store.nextJob('analyze');
    store.db.prepare(`UPDATE jobs SET attempts = 3, updated_at = datetime('now', '-20 minutes')`).run();
    expect(store.recoverStaleJobs('analyze', 15, 3)).toBe(0);
    expect(store.latestAnalysisJob('a')?.status).toBe('failed');
    expect(store.retryFailedJobs('analyze')).toBe(1);
    expect(store.latestAnalysisJob('a')?.status).toBe('pending');
  });

  it('knows when a session already has an analysis queued or running', () => {
    expect(store.hasActiveAnalysis('a')).toBe(false);
    store.enqueue('analyze', { sessionId: 'a' });
    expect(store.hasActiveAnalysis('a')).toBe(true);
    const job = store.nextJob('analyze')!;
    expect(store.hasActiveAnalysis('a')).toBe(true);
    store.finishJob(job.id);
    expect(store.hasActiveAnalysis('a')).toBe(false);
  });
});

describe('saveAnalysis', () => {
  it("keeps the developer's verdicts on recommendations a re-analysis proposes again", () => {
    addSession('s');
    const j1 = journal('s');
    const kept = rec(j1.id, 'Run pg_dump with --disable-row-security.');
    const dropped = rec(j1.id, 'Something else.');
    store.saveAnalysis('s', { observations: [], journal: j1, recommendations: [kept, dropped], runs: [] });
    store.updateRecommendation(kept.id, { approval: 'approved', feedback: 'useful' });
    store.updateRecommendation(dropped.id, { approval: 'rejected' });

    const j2 = journal('s');
    store.saveAnalysis('s', { observations: [], journal: j2, recommendations: [rec(j2.id, '  run pg_dump with  --disable-row-security. '), rec(j2.id, 'A new one.')], runs: [] });
    const recs = store.getJournal('s')!.recommendations;
    expect(recs.map((r) => [r.approval, r.feedback])).toEqual([['approved', 'useful'], ['pending', null]]);
  });
});

describe('counts', () => {
  it('filters observation and session counts by repository', () => {
    addSession('a', '/repo');
    addSession('b', '/other');
    const j = journal('b');
    store.saveAnalysis('b', { observations: [{ id: 'o', sessionId: 'b', category: 'debug-loop', description: 'd', evidence: ['b-u'], suspectedRootCause: 'agent', confidence: 1 }], journal: j, recommendations: [], runs: [] });
    expect(store.sessionCountBetween(null, null)).toBe(2);
    expect(store.sessionCountBetween(null, null, '/repo')).toBe(1);
    expect(store.observationCounts(null, null, '/repo')).toEqual([]);
    expect(store.observationCounts(null, null, '/other')).toHaveLength(1);
    expect(store.countSessions()).toBe(2);
  });
});

it('keeps the data directory and database private', () => {
  expect(fs.statSync(dir).mode & 0o077).toBe(0);
  expect(fs.statSync(path.join(dir, 'data.db')).mode & 0o077).toBe(0);
});

describe('cancelling queued analyses', () => {
  it('cancels pending analyses but keeps the ones asked for by name and running ones', () => {
    store.enqueue('analyze', { sessionId: 'a' });
    store.enqueue('analyze', { sessionId: 'b', force: true });
    store.enqueue('analyze', { sessionId: 'c' });
    const running = store.nextJob('analyze');
    expect(store.cancelPendingAnalyses()).toBe(1);
    const rows = store.db.prepare(`SELECT json_extract(payload, '$.sessionId') AS s, status FROM jobs ORDER BY id`).all();
    expect(rows).toEqual([
      { s: 'a', status: 'running' },
      { s: 'b', status: 'pending' },
      { s: 'c', status: 'cancelled' },
    ]);
    expect(running?.payload.sessionId).toBe('a');
    expect(store.nextJob('analyze')?.payload.sessionId).toBe('b');
    expect(store.nextJob('analyze')).toBeNull();
  });
});

describe('enqueue', () => {
  const pending = () => store.db.prepare(`SELECT payload FROM jobs WHERE status = 'pending' ORDER BY id`).all().map((r: any) => JSON.parse(r.payload));

  it('does not queue a second analysis of a session that already has one waiting', () => {
    expect(store.enqueue('analyze', { sessionId: 'a' })).toBe(true);
    expect(store.enqueue('analyze', { sessionId: 'a' })).toBe(false);
    expect(store.enqueue('analyze', { sessionId: 'b' })).toBe(true);
    expect(pending()).toEqual([{ sessionId: 'a' }, { sessionId: 'b' }]);
  });

  it('turns the waiting job into a forced redo when the new one is forced', () => {
    store.enqueue('analyze', { sessionId: 'a' });
    expect(store.enqueue('analyze', { sessionId: 'a', force: true })).toBe(false);
    expect(store.enqueue('analyze', { sessionId: 'a' })).toBe(false); // never downgraded
    expect(pending()).toEqual([{ sessionId: 'a', force: true }]);
  });

  it('queues a redo while an analysis of the same session is running', () => {
    store.enqueue('analyze', { sessionId: 'a' });
    store.nextJob('analyze');
    expect(store.enqueue('analyze', { sessionId: 'a', force: true })).toBe(true);
    expect(pending()).toEqual([{ sessionId: 'a', force: true }]);
  });
});

describe('re-analysis and text edits', () => {
  const finding = (text: string) => ({ text, evidence: [] });
  const fresh = (sessionId: string) => ({
    ...journal(sessionId), task: 'new task', learning: 'new learning', friction: [finding('new friction')], suggestedAction: 'new action',
  });

  it('keeps the fields the developer edited and refreshes the others', () => {
    addSession('s');
    store.saveAnalysis('s', { observations: [], journal: journal('s'), recommendations: [], runs: [] });
    const id = store.getJournal('s')!.entry.id;
    store.updateJournal(id, { learning: 'my own words' });
    store.updateJournal(id, { friction: [finding('my friction')] });
    store.saveAnalysis('s', { observations: [], journal: fresh('s'), recommendations: [], runs: [] });
    const e = store.getJournal('s')!.entry;
    expect(e).toMatchObject({ learning: 'my own words', friction: [finding('my friction')], task: 'new task', suggestedAction: 'new action', editedByUser: true });
    // Still kept after another re-analysis.
    store.saveAnalysis('s', { observations: [], journal: fresh('s'), recommendations: [], runs: [] });
    expect(store.getJournal('s')!.entry.learning).toBe('my own words');
  });

  it('keeps every text field of an entry edited before edited fields were recorded', () => {
    addSession('s');
    store.saveAnalysis('s', { observations: [], journal: journal('s'), recommendations: [], runs: [] });
    store.db.prepare(`UPDATE journal_entries SET learning = 'old edit', edited_by_user = 1, edited_fields = NULL`).run();
    store.saveAnalysis('s', { observations: [], journal: fresh('s'), recommendations: [], runs: [] });
    expect(store.getJournal('s')!.entry).toMatchObject({ learning: 'old edit', task: 't', friction: [], editedByUser: true });
  });

  it('replaces an entry nobody edited', () => {
    addSession('s');
    store.saveAnalysis('s', { observations: [], journal: journal('s'), recommendations: [], runs: [] });
    store.saveAnalysis('s', { observations: [], journal: fresh('s'), recommendations: [], runs: [] });
    expect(store.getJournal('s')!.entry).toMatchObject({ learning: 'new learning', task: 'new task', editedByUser: false });
  });
});
