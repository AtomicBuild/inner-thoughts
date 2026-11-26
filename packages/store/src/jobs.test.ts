import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, recoverAnalysisJobs, type Store } from './store.js';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-jobs-'));
  dirs.push(dir);
  const s = openStore(dir);
  stores.push(s);
  return s;
}
const age = (s: Store, minutes: number) => s.db.prepare(`UPDATE jobs SET updated_at = datetime('now', ?)`).run(`-${minutes} minutes`);

describe('analysis job recovery', () => {
  it('requeues a job left running by a process that died', () => {
    const s = store();
    s.enqueue('analyze', { sessionId: 's1' });
    expect(s.nextJob('analyze')).not.toBeNull();
    expect(s.nextJob('analyze')).toBeNull(); // stuck: running, never picked again
    age(s, 20);
    expect(recoverAnalysisJobs(s)).toBe(1);
    expect(s.latestAnalysisJob('s1')).toEqual({ status: 'pending', error: null });
    expect(s.nextJob('analyze')?.payload).toEqual({ sessionId: 's1' });
  });

  it('leaves a recently started job alone, since another process may own it', () => {
    const s = store();
    s.enqueue('analyze', { sessionId: 's1' });
    s.nextJob('analyze');
    age(s, 5);
    expect(recoverAnalysisJobs(s)).toBe(0);
    expect(s.latestAnalysisJob('s1')?.status).toBe('running');
  });

  it('fails a job after repeated interruptions instead of retrying forever', () => {
    const s = store();
    s.enqueue('analyze', { sessionId: 's1' });
    for (let i = 0; i < 3; i++) {
      s.nextJob('analyze');
      age(s, 20);
      recoverAnalysisJobs(s);
    }
    expect(s.latestAnalysisJob('s1')).toMatchObject({ status: 'failed' });
    expect(s.nextJob('analyze')).toBeNull();
  });

  it('cancels only queued jobs', () => {
    const s = store();
    s.enqueue('analyze', { sessionId: 'running' });
    s.nextJob('analyze');
    s.enqueue('analyze', { sessionId: 'queued' });
    expect(s.cancelPendingJobs('analyze')).toBe(1);
    expect(s.latestAnalysisJob('running')?.status).toBe('running');
    expect(s.latestAnalysisJob('queued')).toBeNull();
  });
});
