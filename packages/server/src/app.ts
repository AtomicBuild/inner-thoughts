import * as fs from 'node:fs';
import * as path from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context, Next } from 'hono';
import { computeSignals, renderAsset, createRunner, deleteOutboundLogs } from '@inner-thoughts/analysis';
import { ConfigError, defaultDataDir, loadConfig, saveConfig, setConsent, type Config, type Store } from '@inner-thoughts/store';
import { JournalEntry, type Approval, type Feedback } from '@inner-thoughts/core';
import { startWorker, type WorkerHandle } from './worker.js';
import { buildOverview } from './overview.js';
import { buildDashboard } from './dashboard.js';

export interface ServerOptions {
  store: Store;
  webDist: string; // built UI
  port?: number;
  log?: (m: string) => void;
  worker?: boolean;
}

// The fields of a journal entry the developer may edit from the UI.
const JournalPatch = JournalEntry.pick({ task: true, successes: true, friction: true, improvements: true, learning: true, suggestedAction: true }).partial().strict();

// The API serves private transcripts and changes consent, so it answers only
// requests addressed to this server: a page on another site (or one reaching
// it through DNS rebinding) carries another Host or Origin.
export function localOnly(port: number) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  return async (c: Context, next: Next) => {
    const host = c.req.header('host') ?? '';
    if (!hosts.has(host)) return c.json({ error: 'forbidden host' }, 403);
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin !== undefined && !origins.has(origin)) return c.json({ error: 'forbidden origin' }, 403);
    }
    await next();
  };
}

const APPROVALS = new Set(['pending', 'approved', 'rejected']);
const FEEDBACKS = new Set(['useful', 'incorrect', 'completed']);

function publicConfig(cfg: Config) {
  return {
    consent: cfg.consent, excludedRepositories: cfg.excludedRepositories,
  };
}

// The worker is not started here: `start` starts it, so a server that fails
// to bind its port never claims a job.
export function createApp(opts: ServerOptions): { app: Hono; start: () => WorkerHandle | null; stop: () => void } {
  const { store } = opts;
  const log = opts.log ?? (() => {});
  let worker: WorkerHandle | null = null;
  const app = new Hono();
  app.use('*', localOnly(opts.port ?? 4747));
  // config.json exists but cannot be read: say which file and why, never overwrite it.
  app.onError((e, c) => {
    if (e instanceof ConfigError) return c.json({ error: e.message }, 500);
    console.error(e);
    return c.text('Internal Server Error', 500);
  });

  app.get('/api/status', (c) => {
    const cfg = loadConfig();
    return c.json({ sessions: store.countSessions(), jobs: store.countJobs('analyze'), analyzing: worker?.current() ?? null, consent: cfg.consent.externalAnalysis });
  });

  app.get('/api/config', (c) => c.json(publicConfig(loadConfig())));
  app.patch('/api/config', async (c) => {
    let body: Record<string, unknown>;
    try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON settings.' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !['consent', 'excludedRepositories'].includes(key))) {
      return c.json({ error: 'Unsupported settings. Analysis uses the session provider’s CLI login; set claudeModel in config.json.' }, 400);
    }
    const cfg = loadConfig();
    if (body.consent !== undefined) {
      if (typeof body.consent !== 'boolean') return c.json({ error: 'Consent must be true or false.' }, 400);
      // Turning analysis on starts from now: anything queued while it was off
      // (by an older version) is cancelled rather than run all at once.
      if (body.consent && !cfg.consent.externalAnalysis) store.cancelPendingAnalyses();
      setConsent(cfg, body.consent);
    }
    if (body.excludedRepositories !== undefined) {
      if (!Array.isArray(body.excludedRepositories) || !body.excludedRepositories.every((p) => typeof p === 'string')) return c.json({ error: 'Excluded repositories must be a list of paths.' }, 400);
      cfg.excludedRepositories = body.excludedRepositories;
    }
    saveConfig(cfg);
    return c.json(publicConfig(cfg));
  });

  app.get('/api/sessions', (c) => c.json(store.listSessions()));

  app.get('/api/sessions/:id', (c) => {
    const session = store.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'not found' }, 404);
    const events = store.getEvents(session.id);
    return c.json({ session, signals: computeSignals(events), journal: store.getJournal(session.id), analysis: store.latestAnalysisJob(session.id) });
  });

  app.get('/api/sessions/:id/events', (c) => {
    const id = c.req.param('id');
    const ids = c.req.query('ids');
    const events = ids ? store.getEventsByIds(id, ids.split(',')) : store.getEvents(id);
    return c.json(events);
  });

  app.post('/api/sessions/:id/analyze', (c) => {
    const id = c.req.param('id');
    const session = store.getSession(id);
    if (!session) return c.json({ error: 'not found' }, 404);
    const cfg = loadConfig();
    if (!cfg.consent.externalAnalysis) return c.json({ error: 'Enable external analysis consent in Settings first.' }, 409);
    try { createRunner({ agent: session.agent }); }
    catch (error) { return c.json({ error: (error as Error).message }, 400); }
    const latest = store.latestAnalysisJob(id);
    if (latest?.status === 'pending' || latest?.status === 'running') return c.json({ queued: true });
    store.enqueue('analyze', { sessionId: id, force: true });
    return c.json({ queued: true });
  });

  app.delete('/api/sessions/:id', (c) => {
    const id = c.req.param('id');
    store.deleteSession(id);
    deleteOutboundLogs(path.join(defaultDataDir(), 'outbound'), id);
    return c.json({ deleted: true });
  });

  app.get('/api/journal', (c) => c.json(store.listJournal()));

  app.patch('/api/journal/:entryId', async (c) => {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON.' }, 400); }
    const patch = JournalPatch.safeParse(body);
    if (!patch.success) return c.json({ error: `Invalid journal edit: ${patch.error.issues.map((i) => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}` }, 400);
    store.updateJournal(c.req.param('entryId'), patch.data);
    return c.json({ ok: true });
  });

  app.get('/api/recommendations', (c) => c.json(store.listRecommendations()));

  app.patch('/api/recommendations/:id', async (c) => {
    let body: { approval?: string; feedback?: string | null };
    try { body = (await c.req.json()) as typeof body; } catch { return c.json({ error: 'Invalid JSON.' }, 400); }
    if (!body || typeof body !== 'object') return c.json({ error: 'Invalid JSON.' }, 400);
    const patch: { approval?: Approval; feedback?: Feedback | null } = {};
    if (body.approval !== undefined) {
      if (!APPROVALS.has(body.approval)) return c.json({ error: 'bad approval' }, 400);
      patch.approval = body.approval as Approval;
    }
    if (body.feedback !== undefined) {
      if (body.feedback !== null && !FEEDBACKS.has(body.feedback)) return c.json({ error: 'bad feedback' }, 400);
      patch.feedback = body.feedback as Feedback | null;
    }
    const rec = store.updateRecommendation(c.req.param('id'), patch);
    return rec ? c.json(rec) : c.json({ error: 'not found' }, 404);
  });

  app.get('/api/recommendations/:id/asset', (c) => {
    const all = store.listRecommendations();
    const rec = all.find((r) => r.id === c.req.param('id'));
    if (!rec) return c.json({ error: 'not found' }, 404);
    const journal = store.getJournal(rec.sessionId);
    const session = store.getSession(rec.sessionId);
    if (!journal || !session) return c.json({ error: 'not found' }, 404);
    return c.json(renderAsset(rec, journal.entry, session));
  });

  app.get('/api/search', (c) => {
    const q = (c.req.query('q') ?? '').trim();
    return c.json(q.length < 2 ? [] : store.search(q));
  });

  // The Home of the web UI and the Claude Code pane share this.
  app.get('/api/overview', (c) => {
    const repository = c.req.query('repo') ?? '';
    const scope = repository && c.req.query('scope') !== 'all' ? 'repo' : 'all';
    const weeks = Math.min(26, Math.max(1, Number(c.req.query('weeks') ?? 8)));
    return c.json(buildOverview(store, { repository, scope, weeks }));
  });

  app.get('/api/dashboard', (c) => {
    const repository = c.req.query('repo') || null;
    const weeks = Math.min(26, Math.max(4, Number(c.req.query('weeks') ?? 8)));
    return c.json(buildDashboard(store, { repository, weeks }));
  });

  app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

  // Static UI
  if (fs.existsSync(opts.webDist)) {
    app.use('/*', serveStatic({ root: path.relative(process.cwd(), opts.webDist) || '.' }));
    app.get('*', (c) => c.html(fs.readFileSync(path.join(opts.webDist, 'index.html'), 'utf8')));
  } else {
    app.get('*', (c) => c.text(`UI not built (expected ${opts.webDist}). Run: pnpm --filter @inner-thoughts/web build`, 503));
  }

  return {
    app,
    start: () => {
      if (!worker && opts.worker !== false) worker = startWorker(store, log);
      return worker;
    },
    stop: () => {
      worker?.stop();
      worker = null;
    },
  };
}

export interface StartedServer {
  url: string;
  // Stops the worker (a job in progress goes back to the queue) and the server.
  close: () => void;
}

// Resolves once the port is bound and the worker runs; rejects with a
// readable message when the port is taken.
export function startServer(opts: ServerOptions): Promise<StartedServer> {
  const { app, start, stop } = createApp(opts);
  const port = opts.port ?? 4747;
  const url = `http://127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
      start();
      resolve({ url, close: () => { stop(); server.close(); } });
    });
    server.on('error', (e: NodeJS.ErrnoException) => {
      stop();
      reject(new Error(e.code === 'EADDRINUSE'
        ? `port ${port} is already in use (is \`inner-thoughts open\` already running? Open ${url}, or pass --port)`
        : `could not start the server on ${url}: ${e.message}`));
    });
  });
}
