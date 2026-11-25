// Ingestion pipeline: discover → parse → redact → store → enqueue analysis.
// Idempotent: a session whose files did not change is skipped via checkpoint;
// a changed one is re-parsed and its events replaced.
import * as fs from 'node:fs';
import { discoverSessions, parseSession } from '@inner-thoughts/adapter-claude-code';
import { discoverSessions as discoverCodex, parseSession as parseCodex } from '@inner-thoughts/adapter-codex';
import { isExcludedRepository, redact } from '@inner-thoughts/redaction';
import type { Store } from '@inner-thoughts/store';
import type { Event } from '@inner-thoughts/core';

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

function fingerprint(src: { mainPath: string; subagentPaths?: string[]; customTitlePath?: string | null; fingerprint?: string }): string {
  if (src.fingerprint) return src.fingerprint;
  const files = [src.mainPath, ...(src.subagentPaths ?? []), ...(src.customTitlePath ? [src.customTitlePath] : [])];
  return files
    .map((f) => {
      const st = fs.statSync(f);
      return `${f}:${st.size}:${st.mtimeMs}`;
    })
    .join('|');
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
  const res: IngestResult = { discovered: 0, ingested: 0, skipped: 0, excluded: 0, empty: 0, redactions: 0, queued: 0, failed: 0, warnings: [] };
  // Callers print these even in quiet mode (see printWarnings in index.ts).
  const warn = (message: string) => void res.warnings.push(message);
  // One source failing (an unreadable directory, a Codex format change) must
  // not stop the import of the other.
  const discover = <T>(name: string, run: () => T[]): T[] => {
    try {
      return run();
    } catch (e) {
      warn(`${name} sessions skipped: ${(e as Error).message}`);
      return [];
    }
  };
  // Keep --base-dir imports scoped to Claude unless an agent is specified.
  const agent = opts.agent ?? (opts.baseDir ? 'claude-code' : 'all');
  let sources = [
    ...(agent !== 'codex' ? discover('Claude Code', () => discoverSessions(opts.baseDir).map((src) => ({ src, parse: () => parseSession(src) }))) : []),
    ...(agent !== 'claude-code' ? discover('Codex', () => discoverCodex(opts.codexHome, warn).map((src) => ({ src, parse: () => parseCodex(src) }))) : []),
  ];
  if (opts.sessionId) sources = sources.filter(({ src }) => src.sessionId === opts.sessionId);
  res.discovered = sources.length;

  for (const { src, parse } of sources) {
    let fp: string;
    let parsed: ReturnType<typeof parse>;
    try {
      fp = fingerprint(src);
      if (store.getCheckpoint(src.mainPath) === fp) {
        res.skipped++;
        continue;
      }
      parsed = parse();
    } catch (e) {
      // No checkpoint is written, so the session is retried on the next import.
      res.failed++;
      warn(`session ${src.sessionId} skipped: ${(e as Error).message}`);
      continue;
    }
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
    const isNew = !store.hasSession(parsed.session.id);
    store.upsertSession(parsed.session, events);
    store.setCheckpoint(src.mainPath, fp);
    if (opts.autoAnalyzeDays !== undefined && Date.parse(parsed.session.endedAt) >= Date.now() - opts.autoAnalyzeDays * 86400000) {
      store.enqueue('analyze', { sessionId: parsed.session.id });
      res.queued++;
    }
    res.ingested++;
    log(`${isNew ? 'new' : 'updated'} ${parsed.session.id} (${events.length} events) ${parsed.session.title ?? ''}`);
  }
  return res;
}
