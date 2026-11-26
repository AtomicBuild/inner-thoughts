import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStore, loadConfig, type Store } from '@inner-thoughts/store';
import { Session } from '@inner-thoughts/core';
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
  const analyze = (id: string) => app.request(`/api/sessions/${id}/analyze`, { method: 'POST' });
  const addSession = (id: string, agent: 'claude-code' | 'codex' | 'cursor' = 'codex') =>
    store.upsertSession(Session.parse({ id, developer: 'dev', agent, startedAt: '2026-11-01T10:00:00Z', endedAt: '2026-11-01T10:01:00Z', sourcePath: '/test' }), []);
  return { app, store, patch, analyze, addSession };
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

describe('POST /api/sessions/:id/analyze', () => {
  it('requires analysis consent', async () => {
    const { analyze, addSession, store } = setup();
    addSession('s1');
    const res = await analyze('s1');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('consent');
    expect(store.countJobs('analyze').pending).toBe(0);
  });

  it('rejects agents without an analysis runner', async () => {
    const { analyze, addSession, patch, store } = setup();
    await patch({ consent: true });
    addSession('s1', 'cursor');
    const res = await analyze('s1');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('not supported');
    expect(store.countJobs('analyze').pending).toBe(0);
  });

  it('queues a forced analysis once, however often it is requested', async () => {
    const { analyze, addSession, patch, store } = setup();
    await patch({ consent: true });
    addSession('s1');
    expect((await analyze('s1')).status).toBe(200);
    expect((await analyze('s1')).status).toBe(200);
    expect(store.countJobs('analyze').pending).toBe(1);
    expect(store.nextJob('analyze')?.payload).toEqual({ sessionId: 's1', force: true });
  });

  it('returns 404 for an unknown session', async () => {
    const { analyze } = setup();
    expect((await analyze('missing')).status).toBe(404);
  });
});

describe('config endpoints', () => {
  it('reject unsupported settings such as the removed runner and model overrides', async () => {
    const { patch } = setup();
    expect((await patch({ runner: 'anthropic-api' })).status).toBe(400);
    expect((await patch({ models: { small: 'x' } })).status).toBe(400);
    expect((await patch({ consent: 'yes' })).status).toBe(400);
    expect((await patch({ excludedRepositories: [1] })).status).toBe(400);
  });

  it('expose only consent and excluded repositories', async () => {
    const { app } = setup();
    expect(await (await app.request('/api/config')).json()).toEqual({ consent: { externalAnalysis: false }, excludedRepositories: [] });
    expect(await (await app.request('/api/status')).json()).not.toHaveProperty('runner');
  });
});
