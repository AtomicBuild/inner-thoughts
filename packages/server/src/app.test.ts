import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStore, loadConfig, type Store } from '@inner-thoughts/store';
import { createApp } from './app.js';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const s of stores.splice(0)) s.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-app-'));
  dirs.push(dir);
  vi.stubEnv('INNER_THOUGHTS_HOME', dir); // loadConfig/saveConfig read this
  const store = openStore(dir);
  stores.push(store);
  const { app } = createApp({ store, webDist: dir, worker: false });
  const patch = (body: unknown) => app.request('/api/config', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { store, patch };
}

describe('PATCH /api/config consent', () => {
  it('keeps the queue prepared while consent was off when consent is turned on', async () => {
    const { store, patch } = setup();
    store.enqueue('analyze', { sessionId: 'recent' }); // queued by init without consent
    expect((await patch({ consent: true })).status).toBe(200);
    expect(loadConfig().consent.externalAnalysis).toBe(true);
    expect(store.countJobs('analyze').pending).toBe(1);
  });

  it('cancels queued analyses when consent is turned off', async () => {
    const { store, patch } = setup();
    await patch({ consent: true });
    store.enqueue('analyze', { sessionId: 's1' });
    await patch({ consent: false });
    expect(store.countJobs('analyze').pending).toBe(0);
  });

  it('keeps the queue when consent does not change', async () => {
    const { store, patch } = setup();
    await patch({ consent: true });
    store.enqueue('analyze', { sessionId: 's1' });
    await patch({ consent: true, excludedRepositories: [] });
    expect(store.countJobs('analyze').pending).toBe(1);
  });
});
