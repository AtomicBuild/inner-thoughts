// Background analysis worker. Runs inside the server process; one job at a
// time; only when the developer has consented to external analysis.
import { analyzeSession, createAnalysisRunner, formatCost } from '@inner-thoughts/analysis';
import { loadConfig, recoverAnalysisJobs, type Store } from '@inner-thoughts/store';

export interface WorkerHandle {
  stop(): void;
  current: () => string | null;
}

export function startWorker(store: Store, log: (m: string) => void, intervalMs = 3000): WorkerHandle {
  let busy = false;
  let stopped = false;
  let current: string | null = null;

  const tick = async () => {
    if (busy || stopped) return;
    const cfg = loadConfig();
    if (!cfg.consent.externalAnalysis) return;
    recoverAnalysisJobs(store);
    const job = store.nextJob('analyze');
    if (!job) return;
    busy = true;
    const sessionId = String(job.payload.sessionId ?? '');
    current = sessionId;
    try {
      const session = store.getSession(sessionId);
      if (!session) {
        store.finishJob(job.id, 'session not found');
      } else if (session.status === 'analyzed' && !job.payload.force) {
        store.finishJob(job.id);
      } else {
        log(`analyzing ${sessionId.slice(0, 8)} ${session.title ?? ''}`);
        const r = await analyzeSession(store, sessionId, { runner: createAnalysisRunner(session.agent, cfg.claudeModel) });
        log(`done ${sessionId.slice(0, 8)}: ${r.observations.length} observations, cost ${formatCost(r.costUsd)}`);
        store.finishJob(job.id);
      }
    } catch (e) {
      const msg = (e as Error).message;
      log(`failed ${sessionId.slice(0, 8)}: ${msg}`);
      store.finishJob(job.id, msg);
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
    },
    current: () => current,
  };
}
