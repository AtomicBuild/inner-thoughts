// Background analysis. One job at a time; only when the developer has
// consented to external analysis. The same job handling serves the server's
// worker (`inner-thoughts open`) and the hook's `inner-thoughts work`.
import * as path from 'node:path';
import { analyzeSession, createRunner } from '@inner-thoughts/analysis';
import { loadConfig, defaultDataDir, type Job, type Store } from '@inner-thoughts/store';

// An analysis is two CLI calls with a 5-minute timeout each, so a job still
// 'running' after 15 minutes belongs to a process that is gone.
export const STALE_JOB_MINUTES = 15;
// A job that fails this many times stays failed (`work --retry-failed` requeues it).
export const MAX_JOB_ATTEMPTS = 3;

export function recoverAnalysisJobs(store: Store): number {
  return store.recoverStaleJobs('analyze', STALE_JOB_MINUTES, MAX_JOB_ATTEMPTS);
}

export type JobOutcome = 'done' | 'skipped' | 'retry' | 'failed';

// Runs one claimed analysis job and records its outcome. A failure below
// MAX_JOB_ATTEMPTS puts the job back in the queue ('retry'): the usual cause is
// a usage limit or a login problem, and the caller should pause, not drain the
// rest of the queue into failures.
export async function runAnalysisJob(store: Store, job: Job, log: (m: string) => void): Promise<JobOutcome> {
  const sessionId = String(job.payload.sessionId ?? '');
  const session = store.getSession(sessionId);
  if (!session) {
    store.finishJob(job.id, 'session not found');
    return 'failed';
  }
  if (session.status === 'analyzed' && !job.payload.force) {
    store.finishJob(job.id);
    return 'skipped';
  }
  try {
    log(`analyzing ${sessionId.slice(0, 8)} ${session.title ?? ''}`);
    const cfg = loadConfig();
    const runner = createRunner({ agent: session.agent, logDir: path.join(defaultDataDir(), 'outbound'), claudeModel: cfg.claudeModel });
    const r = await analyzeSession(store, sessionId, { runner });
    log(`done ${sessionId.slice(0, 8)}: ${r.observations.length} observations, ${r.costUsd === null ? 'cost not reported by provider' : `$${r.costUsd.toFixed(3)}`}`);
    store.finishJob(job.id);
    return 'done';
  } catch (e) {
    const msg = (e as Error).message;
    if (job.attempts < MAX_JOB_ATTEMPTS) {
      log(`failed ${sessionId.slice(0, 8)} (attempt ${job.attempts} of ${MAX_JOB_ATTEMPTS}, will retry): ${msg}`);
      store.requeueJob(job.id);
      return 'retry';
    }
    log(`failed ${sessionId.slice(0, 8)}: ${msg}`);
    store.finishJob(job.id, msg);
    return 'failed';
  }
}

export interface WorkerHandle {
  // Stops polling; a job in progress goes back to the queue.
  stop(): void;
  current: () => string | null;
}

export function startWorker(store: Store, log: (m: string) => void, intervalMs = 3000): WorkerHandle {
  let busy = false;
  let stopped = false;
  let current: { jobId: number; sessionId: string } | null = null;
  let pausedUntil = 0;
  let configProblem: string | null = null;

  const recovered = recoverAnalysisJobs(store);
  if (recovered) log(`requeued ${recovered} interrupted analysis job(s)`);

  const tick = async () => {
    if (busy || stopped || Date.now() < pausedUntil) return;
    let consent: boolean;
    try {
      consent = loadConfig().consent.externalAnalysis;
    } catch (e) {
      // An unreadable config.json pauses the queue; say so once, not every tick.
      const msg = (e as Error).message;
      if (msg !== configProblem) log(`analysis paused: ${msg}`);
      configProblem = msg;
      return;
    }
    configProblem = null;
    if (!consent) return;
    const job = store.nextJob('analyze');
    if (!job) return;
    busy = true;
    current = { jobId: job.id, sessionId: String(job.payload.sessionId ?? '') };
    try {
      const outcome = await runAnalysisJob(store, job, log);
      if (outcome === 'retry') {
        pausedUntil = Date.now() + 60_000 * job.attempts;
        log(`analysis paused for ${job.attempts} min`);
      }
    } finally {
      busy = false;
      current = null;
    }
  };

  const timer = setInterval(() => void tick(), intervalMs);
  void tick();
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
      if (current) store.requeueJob(current.jobId);
    },
    current: () => current?.sessionId ?? null,
  };
}
