import * as fs from 'node:fs';
import * as path from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { computeSignals, renderAsset, createRunner } from '@inner-thoughts/analysis';
import { loadConfig, saveConfig, type Config, type Store } from '@inner-thoughts/store';
import type { Approval, Feedback } from '@inner-thoughts/core';
import { startWorker, type WorkerHandle } from './worker.js';
import { weeklyReflection } from './reflect.js';
import { buildOverview } from './overview.js';
import { buildDashboard } from './dashboard.js';
import { integrationStatuses, providerReadiness } from './integrations.js';
import { INTEGRATIONS } from '@inner-thoughts/core';

export interface ServerOptions {
  store: Store;
  webDist: string; // built UI
  port?: number;
  log?: (m: string) => void;
  worker?: boolean;
  // Re-scan the enabled agents' transcripts; provided by the CLI, which owns ingest.
  importSessions?: () => { ingested: number };
}

const APPROVALS = new Set(['pending', 'approved', 'rejected']);
const FEEDBACKS = new Set(['useful', 'incorrect', 'completed']);

function publicConfig(cfg: Config) {
  return {
    consent: cfg.consent, integrations: cfg.integrations, excludedRepositories: cfg.excludedRepositories,
  };
}

export function createApp(opts: ServerOptions): { app: Hono; worker: WorkerHandle | null } {
  const { store } = opts;
  const log = opts.log ?? (() => {});
  const worker = opts.worker === false ? null : startWorker(store, log);
  const app = new Hono();

  app.get('/api/status', (c) => {
    const cfg = loadConfig();
    return c.json({ sessions: store.listSessions().length, jobs: store.countJobs('analyze'), analyzing: worker?.current() ?? null, consent: cfg.consent.externalAnalysis, runner: 'automatic' });
  });

  app.get('/api/config', (c) => c.json(publicConfig(loadConfig())));
  app.post('/api/import', (c) => c.json(opts.importSessions ? opts.importSessions() : { ingested: 0 }));
  app.get('/api/integrations', async (c) => c.json(await integrationStatuses(store, loadConfig(), c.req.query('fresh') === '1')));
  app.patch('/api/config', async (c) => {
    let body: Record<string, unknown>;
    try { body = await c.req.json(); } catch { return c.json({ error: 'Invalid JSON settings.' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !['consent', 'excludedRepositories', 'integrations'].includes(key))) {
      return c.json({ error: 'Unsupported settings. Analysis uses the session provider’s CLI login and configured model.' }, 400);
    }
    const cfg = loadConfig();
    if (body.consent !== undefined) {
      if (typeof body.consent !== 'boolean') return c.json({ error: 'Consent must be true or false.' }, 400);
      cfg.consent.externalAnalysis = body.consent;
    }
    if (body.excludedRepositories !== undefined) {
      if (!Array.isArray(body.excludedRepositories) || !body.excludedRepositories.every((p) => typeof p === 'string')) return c.json({ error: 'Excluded repositories must be a list of paths.' }, 400);
      cfg.excludedRepositories = body.excludedRepositories;
    }
    if (body.integrations !== undefined) {
      const wanted = body.integrations as Record<string, unknown>;
      if (!wanted || typeof wanted !== 'object' || Array.isArray(wanted)) return c.json({ error: 'Integrations must be an object of true/false values.' }, 400);
      for (const info of INTEGRATIONS) {
        const v = wanted[info.id];
        if (typeof v === 'boolean' && (info.available || !v)) cfg.integrations[info.id] = v;
      }
    }
    saveConfig(cfg);
    return c.json(publicConfig(cfg));
  });

  app.get('/api/sessions', (c) => c.json(store.listSessions()));

  app.get('/api/sessions/:id', async (c) => {
    const session = store.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'not found' }, 404);
    const events = store.getEvents(session.id);
    const provider = await providerReadiness(session.agent, c.req.query('fresh') === '1');
    return c.json({ session, signals: computeSignals(events), journal: store.getJournal(session.id), analysis: store.latestAnalysisJob(session.id), provider });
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
    store.deleteSession(c.req.param('id'));
    return c.json({ deleted: true });
  });

  app.get('/api/journal', (c) => c.json(store.listJournal()));

  app.patch('/api/journal/:entryId', async (c) => {
    const patch = (await c.req.json()) as Record<string, unknown>;
    store.updateJournal(c.req.param('entryId'), patch);
    return c.json({ ok: true });
  });

  app.get('/api/recommendations', (c) => c.json(store.listRecommendations()));

  app.patch('/api/recommendations/:id', async (c) => {
    const body = (await c.req.json()) as { approval?: string; feedback?: string | null };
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

  // Weekly pattern view (PRD P1 pattern recognition): observation counts by
  // category per ISO week, plus recommendation adoption.
  app.get('/api/patterns', (c) => {
    const weeks = Math.min(26, Math.max(1, Number(c.req.query('weeks') ?? 8)));
    const now = new Date();
    const day = (now.getUTCDay() + 6) % 7; // Monday = 0
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day));
    const out = [];
    for (let i = 0; i < weeks; i++) {
      const start = new Date(monday.getTime() - i * 7 * 86400000);
      const end = new Date(start.getTime() + 7 * 86400000);
      const since = start.toISOString();
      const until = end.toISOString();
      out.push({ weekStart: since.slice(0, 10), sessions: store.sessionCountBetween(since, until), categories: store.observationCounts(since, until) });
    }
    const recs = store.listRecommendations();
    const adoption = {
      total: recs.length,
      approved: recs.filter((r) => r.approval === 'approved').length,
      rejected: recs.filter((r) => r.approval === 'rejected').length,
      completed: recs.filter((r) => r.feedback === 'completed').length,
      useful: recs.filter((r) => r.feedback === 'useful').length,
      incorrect: recs.filter((r) => r.feedback === 'incorrect').length,
    };
    return c.json({ weeks: out, adoption, allTime: store.observationCounts(null, null), reflection: weeklyReflection(store, 0), previousReflection: weeklyReflection(store, 1) });
  });

  // Static UI
  if (fs.existsSync(opts.webDist)) {
    app.use('/*', serveStatic({ root: path.relative(process.cwd(), opts.webDist) || '.' }));
    app.get('*', (c) => c.html(fs.readFileSync(path.join(opts.webDist, 'index.html'), 'utf8')));
  } else {
    app.get('*', (c) => c.text(`UI not built (expected ${opts.webDist}). Run: pnpm --filter @inner-thoughts/web build`, 503));
  }

  return { app, worker };
}

export function startServer(opts: ServerOptions): { url: string; close: () => void } {
  const { app, worker } = createApp(opts);
  const port = opts.port ?? 4747;
  const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      worker?.stop();
      server.close();
    },
  };
}
