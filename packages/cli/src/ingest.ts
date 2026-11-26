// Ingestion pipeline: discover → parse → redact → store → enqueue analysis.
// Idempotent: a session whose files did not change is skipped via checkpoint;
// a changed one is re-parsed and its events replaced.
import * as fs from 'node:fs';
import * as claude from '@inner-thoughts/adapter-claude-code';
import * as codex from '@inner-thoughts/adapter-codex';
import { isExcludedRepository, redact } from '@inner-thoughts/redaction';
import type { Store } from '@inner-thoughts/store';
import type { Event, NormalizedSession } from '@inner-thoughts/core';

export interface IngestOptions {
  agent?: 'claude-code' | 'codex' | 'all';
  baseDir?: string;
  codexHome?: string;
  sessionId?: string;
  excludedRepositories?: string[];
  autoAnalyzeDays?: number; // undefined = never enqueue
  log?: (msg: string) => void;
}

export interface IngestResult {
  discovered: number;
  ingested: number;
  skipped: number;
  excluded: number;
  empty: number;
  redactions: number;
  queued: number;
  failed: number; // sources that could not be read; retried on the next import
  warnings: string[];
}

// What the import loop needs from any adapter's session source.
interface Source {
  sessionId: string;
  checkpointKey: string; // store key of the last imported fingerprint
  fingerprint(): string; // changes whenever the session's data changes
  parse(): NormalizedSession | null;
  // Applied after redaction, so a secret crossing the limit is still redacted.
  titleLimit?: number;
}

function fileFingerprint(files: string[]): string {
  return files
    .map((f) => {
      const st = fs.statSync(f);
      return `${f}:${st.size}:${st.mtimeMs}`;
    })
    .join('|');
}

function claudeSources(baseDir?: string): Source[] {
  return claude.discoverSessions(baseDir).map((src) => ({
    sessionId: src.sessionId,
    checkpointKey: src.mainPath,
    fingerprint: () => {
      const files = [src.mainPath, ...src.subagentPaths, ...(src.customTitlePath ? [src.customTitlePath] : [])];
      return fileFingerprint(files);
    },
    parse: () => claude.parseSession(src),
  }));
}

function codexSources(home: string | undefined, warn: (message: string) => void): Source[] {
  return codex.discoverSessions(home, warn).map((src) => ({
    sessionId: src.sessionId,
    checkpointKey: src.checkpointKey,
    fingerprint: () => (src.kind === 'history' ? src.fingerprint : fileFingerprint([src.path])),
    parse: () => codex.parseSession(src, warn),
    titleLimit: 120, // Codex titles are the full first prompt
  }));
}

// Event ids cited by the session's journal and observations that the new events no longer contain.
function staleEvidence(store: Store, sessionId: string, events: Event[]): number {
  const journal = store.getJournal(sessionId);
  if (!journal) return 0;
  const { entry, observations } = journal;
  const cited = new Set([
    ...[...entry.successes, ...entry.friction, ...entry.improvements].flatMap((f) => f.evidence),
    ...observations.flatMap((o) => o.evidence),
  ]);
  const current = new Set(events.map((e) => e.id));
  return [...cited].filter((id) => !current.has(id)).length;
}

function redactEvent(e: Event): { event: Event; hits: number } {
  const content = redact(e.content);
  const input = e.toolInput ? redact(e.toolInput) : null;
  return {
    event: { ...e, content: content.text, toolInput: input ? input.text : e.toolInput },
    hits: content.total + (input?.total ?? 0),
  };
}

export function ingest(store: Store, opts: IngestOptions = {}): IngestResult {
  const log = opts.log ?? (() => {});
  const res: IngestResult = {
    discovered: 0, ingested: 0, skipped: 0, excluded: 0, empty: 0, redactions: 0, queued: 0, failed: 0, warnings: [],
  };
  // Callers print these even in quiet mode (see printWarnings in index.ts).
  const warn = (message: string) => void res.warnings.push(message);
  // One source failing (an unreadable directory, a Codex format change) must
  // not stop the import of the other.
  const discover = (name: string, find: () => Source[]): Source[] => {
    try {
      return find();
    } catch (e) {
      warn(`${name} sessions skipped: ${(e as Error).message}`);
      return [];
    }
  };
  // Keep --base-dir imports scoped to Claude unless an agent is specified.
  const agent = opts.agent ?? (opts.baseDir ? 'claude-code' : 'all');
  let sources = [
    ...(agent !== 'codex' ? discover('Claude Code', () => claudeSources(opts.baseDir)) : []),
    ...(agent !== 'claude-code' ? discover('Codex', () => codexSources(opts.codexHome, warn)) : []),
  ];
  if (opts.sessionId) sources = sources.filter((src) => src.sessionId === opts.sessionId);
  res.discovered = sources.length;

  for (const src of sources) {
    let fp: string;
    let parsed: NormalizedSession | null;
    try {
      fp = src.fingerprint();
      if (store.getCheckpoint(src.checkpointKey) === fp) {
        res.skipped++;
        continue;
      }
      parsed = src.parse();
    } catch (e) {
      // No checkpoint is written, so the session is retried on the next import.
      res.failed++;
      warn(`session ${src.sessionId} skipped: ${(e as Error).message}`);
      continue;
    }
    if (!parsed) {
      res.empty++;
      store.setCheckpoint(src.checkpointKey, fp);
      continue;
    }
    if (isExcludedRepository(parsed.session.repository, opts.excludedRepositories ?? [])) {
      res.excluded++;
      store.setCheckpoint(src.checkpointKey, fp);
      continue;
    }
    const events: Event[] = [];
    if (parsed.session.title) {
      const title = redact(parsed.session.title);
      parsed.session.title = title.text.slice(0, src.titleLimit);
      res.redactions += title.total;
    }
    for (const e of parsed.events) {
      const r = redactEvent(e);
      res.redactions += r.hits;
      events.push(r.event);
    }
    const isNew = !store.hasSession(parsed.session.id);
    const stale = isNew ? 0 : staleEvidence(store, parsed.session.id, events);
    if (stale) {
      // Event ids change when Codex migrates a rollout into its history database.
      // Re-analysis is left to the developer: it replaces the session's recommendations,
      // including approved lessons.
      warn(`session ${parsed.session.id}: ${stale} journal evidence link(s) no longer match the imported transcript. `
        + 'Re-analyze to refresh them (this replaces the session\'s recommendations).');
    }
    store.upsertSession(parsed.session, events);
    store.setCheckpoint(src.checkpointKey, fp);
    if (opts.autoAnalyzeDays !== undefined && Date.parse(parsed.session.endedAt) >= Date.now() - opts.autoAnalyzeDays * 86400000) {
      store.enqueue('analyze', { sessionId: parsed.session.id });
      res.queued++;
    }
    res.ingested++;
    log(`${isNew ? 'new' : 'updated'} ${parsed.session.id} (${events.length} events) ${parsed.session.title ?? ''}`);
  }
  return res;
}
