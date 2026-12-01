import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Event, Session } from '@inner-thoughts/core';
import { openStore, saveConfig, DEFAULT_CONFIG, type Store } from '@inner-thoughts/store';
import { createApp } from './app.js';
import { runAnalysisJob, MAX_JOB_ATTEMPTS } from './worker.js';

let dir = '';
let store: Store;
const at = '2026-11-20T10:00:00.000Z';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-'));
  vi.stubEnv('INNER_THOUGHTS_HOME', dir);
  store = openStore(dir);
});
afterEach(() => {
  store.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function addSession(id: string, agent = 'claude-code') {
  store.upsertSession(Session.parse({ id, developer: 'dev', agent, repository: '/repo', startedAt: at, endedAt: at, sourcePath: '/t' }), [
    Event.parse({ id: `${id}-u`, sessionId: id, type: 'user_message', role: 'user', timestamp: at, content: 'hi' }),
  ]);
}

describe('local API', () => {
  const app = () => createApp({ store, webDist: path.join(dir, 'no-ui'), port: 4747, worker: false }).app;
  const local = { host: '127.0.0.1:4747' };

  it('reports an unreadable config.json instead of overwriting it', async () => {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, '{ "consent": { "externalAnalysis": true }, }');
    const get = await app().request('/api/config', { headers: local });
    expect(get.status).toBe(500);
    expect((await get.json()).error).toMatch(/config\.json is not valid JSON/);
    const patch = await app().request('/api/config', { method: 'PATCH', headers: { ...local, 'content-type': 'application/json' }, body: '{"consent":false}' });
    expect(patch.status).toBe(500);
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "consent": { "externalAnalysis": true }, }');
  });

  it('answers only requests addressed to itself', async () => {
    addSession('s');
    expect((await app().request('/api/sessions', { headers: local })).status).toBe(200);
    expect((await app().request('/api/sessions', { headers: { host: 'localhost:4747' } })).status).toBe(200);
    // A page that rebinds its own name to 127.0.0.1 still sends its own Host.
    expect((await app().request('/api/sessions', { headers: { host: 'evil.example:4747' } })).status).toBe(403);
    const patch = (headers: Record<string, string>) => app().request('/api/config', { method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: '{"consent":true}' });
    expect((await patch({ ...local, origin: 'http://evil.example' })).status).toBe(403);
    expect((await patch({ ...local, origin: 'http://127.0.0.1:4747' })).status).toBe(200);
  });

  it('rejects journal edits that would corrupt the entry', async () => {
    const send = (body: string) => app().request('/api/journal/x', { method: 'PATCH', headers: { ...local, 'content-type': 'application/json' }, body });
    expect((await send('not json')).status).toBe(400);
    expect((await send('{"successes":"a string"}')).status).toBe(400);
    expect((await send('{"editedByUser":true}')).status).toBe(400);
    expect((await send('{"learning":"Keep this"}')).status).toBe(200);
  });

  it('returns 404 for unknown API routes instead of the UI', async () => {
    const r = await app().request('/api/nope', { headers: local });
    expect(r.status).toBe(404);
  });
});

describe('runAnalysisJob', () => {
  it('requeues a failed analysis until it has used its attempts', async () => {
    saveConfig({ ...DEFAULT_CONFIG, consent: { externalAnalysis: true } }, dir);
    addSession('s', 'cursor'); // no runner for this agent: the analysis throws
    store.enqueue('analyze', { sessionId: 's' });
    const outcomes = [];
    for (let i = 0; i < MAX_JOB_ATTEMPTS; i++) outcomes.push(await runAnalysisJob(store, store.nextJob('analyze')!, () => {}));
    expect(outcomes).toEqual(['retry', 'retry', 'failed']);
    expect(store.latestAnalysisJob('s')).toMatchObject({ status: 'failed' });
    expect(store.nextJob('analyze')).toBeNull();
  });
});
