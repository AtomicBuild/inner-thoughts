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
  const warn = opts.log ?? ((message: string) => console.warn(message));
  const res: IngestResult = { discovered: 0, ingested: 0, skipped: 0, excluded: 0, empty: 0, redactions: 0, queued: 0 };
  // Keep --base-dir imports scoped to Claude unless an agent is specified.
  const agent = opts.agent ?? (opts.baseDir ? 'claude-code' : 'all');
  let sources = [
    ...(agent !== 'codex' ? discoverSessions(opts.baseDir).map((src) => ({ src, parse: () => parseSession(src) })) : []),
    ...(agent !== 'claude-code' ? discoverCodex(opts.codexHome, warn).map((src) => ({ src, parse: () => parseCodex(src, warn, (repository) => !isExcludedRepository(repository, opts.excludedRepositories ?? [])) })) : []),
  ];
  if (opts.sessionId) {
    type Tree = { sessionId: string; children?: Tree[] };
    const contains = (src: Tree): boolean =>
      src.sessionId === opts.sessionId || Boolean(src.children?.some(contains));
    sources = sources.filter(({ src }) => contains(src));
  }
  res.discovered = sources.length;

  const queue = (sessionId: string) => {
    const session = store.getSession(sessionId);
    if (session && session.status !== 'analyzed' && opts.autoAnalyzeDays !== undefined &&
        !isExcludedRepository(session.repository, opts.excludedRepositories ?? []) &&
        Date.parse(session.endedAt) >= Date.now() - opts.autoAnalyzeDays * 86400000 &&
        store.enqueue('analyze', { sessionId })) res.queued++;
  };

  for (const { src, parse } of sources) {
    const fp = `${fingerprint(src)}|excluded:${JSON.stringify([...(opts.excludedRepositories ?? [])].sort())}`;
    if (store.getCheckpoint(src.mainPath) === fp) {
      res.skipped++;
      // A prior local-only capture may have happened before consent. An end
      // hook can queue that unchanged session without reimporting its events.
      queue(src.sessionId);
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
    const isNew = !store.hasSession(parsed.session.id);
    store.upsertSession(parsed.session, events);
    store.setCheckpoint(src.mainPath, fp);
    queue(parsed.session.id);
    res.ingested++;
    log(`${isNew ? 'new' : 'updated'} ${parsed.session.id} (${events.length} events) ${parsed.session.title ?? ''}`);
  }
  return res;
}
