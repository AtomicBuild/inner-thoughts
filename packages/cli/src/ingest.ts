// Ingestion pipeline: discover → parse → redact → store → enqueue analysis.
// Idempotent: a session whose files did not change is skipped via checkpoint;
// a changed one is re-parsed and its events replaced.
import * as fs from 'node:fs';
import { discoverSessions, parseSession } from '@inner-thoughts/adapter-claude-code';
import { discoverSessions as discoverCodex, parseSession as parseCodex } from '@inner-thoughts/adapter-codex';
import { discoverCursorSessions, parseCursorSession } from '@inner-thoughts/adapter-cursor';
import { isExcludedRepository, redact } from '@inner-thoughts/redaction';
import type { Store } from '@inner-thoughts/store';
import type { AgentId, Event, NormalizedSession } from '@inner-thoughts/core';

export interface IngestOptions {
  agent?: AgentId | 'all'; // explicit source, e.g. --agent codex
  agents?: AgentId[]; // enabled integrations; default: Claude Code and Codex
  baseDir?: string; // Claude projects directory
  codexHome?: string;
  cursorDir?: string; // Cursor projects directory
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

// Adapter-neutral view of one session on disk.
interface Source {
  sessionId: string;
  mainPath: string; // checkpoint key
  fingerprint?: string;
  files: string[];
  parse: () => NormalizedSession | null;
}

function discoverAll(opts: IngestOptions): Source[] {
  // Keep --base-dir imports scoped to Claude unless an agent is specified.
  const wanted: AgentId[] = opts.agent && opts.agent !== 'all' ? [opts.agent]
    : opts.agent === 'all' ? ['claude-code', 'codex', 'cursor']
    : opts.baseDir ? ['claude-code']
    : opts.cursorDir ? ['cursor']
    : opts.agents ?? ['claude-code', 'codex'];
  const out: Source[] = [];
  if (wanted.includes('claude-code')) {
    for (const s of discoverSessions(opts.baseDir)) {
      out.push({ sessionId: s.sessionId, mainPath: s.mainPath, files: [s.mainPath, ...s.subagentPaths, ...(s.customTitlePath ? [s.customTitlePath] : [])], parse: () => parseSession(s) });
    }
  }
  if (wanted.includes('codex')) {
    for (const s of discoverCodex(opts.codexHome)) {
      out.push({ sessionId: s.sessionId, mainPath: s.mainPath, fingerprint: s.fingerprint, files: [s.mainPath], parse: () => parseCodex(s) });
    }
  }
  if (wanted.includes('cursor')) {
    for (const s of discoverCursorSessions(opts.cursorDir)) {
      out.push({ sessionId: s.sessionId, mainPath: s.mainPath, files: [s.mainPath, ...s.subagentPaths], parse: () => parseCursorSession(s) });
    }
  }
  return out;
}

function fingerprint(src: Source): string {
  if (src.fingerprint) return src.fingerprint;
  return src.files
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
  const res: IngestResult = { discovered: 0, ingested: 0, skipped: 0, excluded: 0, empty: 0, redactions: 0, queued: 0 };
  let sources = discoverAll(opts);
  if (opts.sessionId) sources = sources.filter((s) => s.sessionId === opts.sessionId);
  res.discovered = sources.length;

  for (const src of sources) {
    const fp = fingerprint(src);
    if (store.getCheckpoint(src.mainPath) === fp) {
      res.skipped++;
      continue;
    }
    const parsed = src.parse();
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
