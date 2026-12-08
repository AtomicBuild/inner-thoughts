// Ingestion pipeline: discover → parse → redact → store → enqueue analysis.
// Idempotent: a session whose files did not change is skipped via checkpoint;
// a changed one is re-parsed and its events replaced. One unreadable
// transcript (or source) is counted and skipped, never fatal.
import * as fs from 'node:fs';
import { discoverSessions, parseSession } from '@inner-thoughts/adapter-claude-code';
import { discoverSessions as discoverCodex, parseSession as parseCodex } from '@inner-thoughts/adapter-codex';
import { isExcludedRepository, redact, redactJson } from '@inner-thoughts/redaction';
import type { Store } from '@inner-thoughts/store';
import type { Event, NormalizedSession } from '@inner-thoughts/core';

export interface IngestOptions {
  agent?: 'claude-code' | 'codex' | 'all';
  baseDir?: string;
  codexHome?: string;
  sessionId?: string;
  excludedRepositories?: string[];
  autoAnalyzeDays?: number; // undefined = never enqueue
  // Sessions that ended before this moment are never queued here (config analyzeSince).
  analyzeSince?: string | null;
  // Set by the SessionEnd hook: the session is over, so queue it even though
  // its file just changed, and queue it again if it was analyzed while it was
  // still running.
  sessionEnded?: boolean;
  log?: (msg: string) => void;
  // Log only failures (for `open`, `init` and the hook).
  logFailuresOnly?: boolean;
}

export interface IngestResult {
  discovered: number;
  ingested: number;
  skipped: number;
  excluded: number;
  empty: number;
  failed: number;
  redactions: number;
  queued: number;
}

// A transcript written to in the last few minutes probably belongs to a
// session still running: analyzing it now would freeze a journal of its
// first minutes. The SessionEnd hook queues it when it ends.
const SETTLE_MS = 10 * 60_000;

interface Source {
  sessionId: string;
  mainPath: string;
  subagentPaths?: string[];
  customTitlePath?: string | null;
  fingerprint?: string;
}

function fingerprint(src: Source): string {
  if (src.fingerprint) return src.fingerprint;
  const files = [src.mainPath, ...(src.subagentPaths ?? []), ...(src.customTitlePath ? [src.customTitlePath] : [])];
  return files
    .map((f) => {
      const st = fs.statSync(f);
      return `${f}:${st.size}:${st.mtimeMs}`;
    })
    .join('|');
}

function recentlyWritten(src: Source, now: number): boolean {
  try {
    return now - fs.statSync(src.mainPath).mtimeMs < SETTLE_MS;
  } catch {
    return false; // not a plain file (database-backed sources): treat as settled
  }
}

function redactEvent(e: Event): { event: Event; hits: number } {
  const content = redact(e.content);
  const input = e.toolInput ? redactJson(e.toolInput) : null;
  return {
    event: { ...e, content: content.text, toolInput: input ? input.text : e.toolInput },
    hits: content.total + (input?.total ?? 0),
  };
}

export function ingest(store: Store, opts: IngestOptions = {}): IngestResult {
  const log = opts.log ?? (() => {});
  const info = opts.logFailuresOnly ? () => {} : log;
  const res: IngestResult = { discovered: 0, ingested: 0, skipped: 0, excluded: 0, empty: 0, failed: 0, redactions: 0, queued: 0 };
  // Keep --base-dir imports scoped to Claude unless an agent is specified.
  const agent = opts.agent ?? (opts.baseDir ? 'claude-code' : 'all');
  const discover = (name: string, find: () => Array<{ src: Source; parse: () => NormalizedSession | null }>) => {
    try {
      return find();
    } catch (e) {
      res.failed++;
      log(`could not list ${name} sessions: ${(e as Error).message}`);
      return [];
    }
  };
  let sources = [
    ...(agent !== 'codex' ? discover('Claude Code', () => discoverSessions(opts.baseDir).map((src) => ({ src, parse: () => parseSession(src) }))) : []),
    ...(agent !== 'claude-code' ? discover('Codex', () => discoverCodex(opts.codexHome, log).map((src) => ({ src, parse: () => parseCodex(src, log, (repository) => !isExcludedRepository(repository, opts.excludedRepositories ?? [])) }))) : []),
  ];
  if (opts.sessionId) {
    type Tree = { sessionId: string; children?: Tree[] };
    const contains = (src: Tree): boolean =>
      src.sessionId === opts.sessionId || Boolean(src.children?.some(contains));
    sources = sources.filter(({ src }) => contains(src));
  }
  res.discovered = sources.length;
  const now = Date.now();
  const since = opts.analyzeSince ? Date.parse(opts.analyzeSince) : Number.NEGATIVE_INFINITY;
  const inWindow = (endedAt: string) =>
    opts.autoAnalyzeDays !== undefined && Date.parse(endedAt) >= Math.max(now - opts.autoAnalyzeDays * 86_400_000, since);

  for (const { src, parse } of sources) {
    try {
      const fp = fingerprint(src);
      if (store.getCheckpoint(src.mainPath) === fp) {
        res.skipped++;
        // Imported while it was still being written, so not queued then: queue
        // it once it has settled, unless it was ever queued before.
        const known = store.getSession(src.sessionId);
        if (known?.status === 'captured' && inWindow(known.endedAt) && !isExcludedRepository(known.repository, opts.excludedRepositories ?? []) && (opts.sessionEnded || !recentlyWritten(src, now)) && store.latestAnalysisJob(known.id) === null) {
          if (store.enqueue('analyze', { sessionId: known.id })) res.queued++;
        } else if (known?.status === 'analyzed' && opts.sessionEnded && inWindow(known.endedAt) &&
          !isExcludedRepository(known.repository, opts.excludedRepositories ?? []) && !store.hasActiveAnalysis(known.id) &&
          (store.analyzedThrough(known.id) ?? known.endedAt) !== known.endedAt) {
          if (store.enqueue('analyze', { sessionId: known.id, force: true })) res.queued++;
        }
        continue;
      }
      const parsed = parse();
      if (!parsed) {
        res.empty++;
        store.setCheckpoint(src.mainPath, fp);
        continue;
      }
      if (isExcludedRepository(parsed.session.repository, opts.excludedRepositories ?? [])) {
        res.excluded++;
        store.setCheckpoint(src.mainPath, fp);
        continue;
      }
      const events: Event[] = [];
      if (parsed.session.title) {
        const title = redact(parsed.session.title);
        parsed.session.title = parsed.session.agent === 'codex' ? title.text.slice(0, 120) : title.text;
        res.redactions += title.total;
      }
      for (const e of parsed.events) {
        const r = redactEvent(e);
        res.redactions += r.hits;
        events.push(r.event);
      }
      const previous = store.getSession(parsed.session.id);
      store.upsertSession(parsed.session, events);
      store.setCheckpoint(src.mainPath, fp);
      res.ingested++;
      info(`${previous ? 'updated' : 'new'} ${parsed.session.id} (${events.length} events) ${parsed.session.title ?? ''}`);

      if (!inWindow(parsed.session.endedAt) || store.hasActiveAnalysis(parsed.session.id)) continue;
      if (!opts.sessionEnded && recentlyWritten(src, now)) continue;
      if (previous?.status === 'analyzed') {
        // Analyzed while it was still running: redo it now that it has ended.
        const covered = store.analyzedThrough(parsed.session.id) ?? previous.endedAt;
        if (opts.sessionEnded && covered !== parsed.session.endedAt) {
          if (store.enqueue('analyze', { sessionId: parsed.session.id, force: true })) res.queued++;
        }
        continue;
      }
      if (store.enqueue('analyze', { sessionId: parsed.session.id })) res.queued++;
    } catch (e) {
      res.failed++;
      log(`could not import ${src.mainPath}: ${(e as Error).message}`);
    }
  }
  return res;
}
