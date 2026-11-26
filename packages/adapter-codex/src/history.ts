// Newer Codex versions migrate rollouts into paginated SQLite history:
// state_<n>.sqlite catalogues threads, thread_history_<n>.sqlite holds their
// items. Both are opened read-only; the journal is the only database we write.
// The schema is Codex-internal, so rows are validated before use.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { z } from 'zod';
import type { Event, NormalizedSession } from '@inner-thoughts/core';
import type { HistorySource } from './discover.js';
import { asObject, nonEmptyString, type Json } from './jsonl.js';
import { blockText, isSetupMessage } from './content.js';
import {
  buildSession, byTime, firstPrompt, makeEvent, warnSkipped, type EventContext, type EventFields, type Warn,
} from './session.js';

const ThreadRow = z.object({
  id: z.string(),
  cwd: z.string(),
  title: z.string(),
  name: z.string().nullish(),
  cli_version: z.string().nullish(),
  model: z.string().nullish(),
  git_branch: z.string().nullish(),
  source: z.string(),
  created_at: z.number(),
  created_at_ms: z.number().nullish(),
});
export type HistoryThread = z.infer<typeof ThreadRow>;

const ItemRow = z.object({
  turn_id: z.string(),
  item_id: z.string(),
  created_at_ms: z.number(),
  started_at_ms: z.number().nullable(),
  completed_at_ms: z.number().nullable(),
  item_json: z.string(),
});
type ItemRow = z.infer<typeof ItemRow>;

const ThreadStats = z.object({ items: z.number() });

// Highest-numbered `<prefix>_<n>.sqlite`: older versions are left behind by migrations.
function databasePath(home: string, prefix: string): string | null {
  if (!fs.existsSync(home)) return null;
  const pattern = new RegExp(`^${prefix}_([0-9]+)\\.sqlite$`);
  const latest = fs
    .readdirSync(home)
    .map((name) => ({ name, version: Number(pattern.exec(name)?.[1] ?? NaN) }))
    .filter((db) => Number.isFinite(db.version))
    .sort((a, b) => b.version - a.version)[0];
  return latest ? path.join(home, latest.name) : null;
}

function withDatabase<T>(file: string, read: (db: Database.Database) => T): T {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export function discoverHistory(home: string, warn: (message: string) => void = () => {}): HistorySource[] {
  const statePath = databasePath(home, 'state');
  const historyPath = databasePath(home, 'thread_history');
  if (!statePath || !historyPath) return [];
  const rows = withDatabase(statePath, (state) => state.prepare('SELECT * FROM threads ORDER BY created_at, id').all());
  return withDatabase(historyPath, (history) => {
    const stats = history.prepare(`
      SELECT COUNT(*) AS items, MAX(rollout_ordinal) AS ordinal, MAX(updated_at_ordinal) AS revision,
             MAX(completed_at_ms) AS completed, SUM(length(item_json)) AS bytes
      FROM thread_items WHERE thread_id = ?`);
    const sources: HistorySource[] = [];
    let invalid = 0;
    for (const row of rows) {
      const thread = ThreadRow.safeParse(row);
      if (!thread.success) {
        invalid++;
        continue;
      }
      const revision = stats.get(thread.data.id);
      // Only catalogued threads are imported, not orphaned history left by deleted sessions.
      if (!ThreadStats.parse(revision).items) continue;
      // The raw catalogue row and item statistics: any change to either re-imports the thread.
      const digest = createHash('sha256').update(JSON.stringify([row, revision])).digest('hex');
      const fingerprint = `codex-history-v1:${digest}`;
      sources.push({
        kind: 'history',
        sessionId: thread.data.id,
        databasePath: historyPath,
        thread: thread.data,
        checkpointKey: `${historyPath}#thread=${thread.data.id}`,
        fingerprint,
      });
    }
    if (invalid) warn(`${invalid} Codex history thread(s) skipped: unexpected catalogue format`);
    return sources;
  });
}

function readItems(src: HistorySource, onInvalid: () => void): ItemRow[] {
  const rows = withDatabase(src.databasePath, (db) =>
    db
      .prepare(`
        SELECT turn_id, item_id, created_at_ms, started_at_ms, completed_at_ms, item_json
        FROM thread_items WHERE thread_id = ? ORDER BY rollout_ordinal, turn_id, item_id`)
      .all(src.sessionId),
  );
  // Rows with an unexpected shape are skipped like malformed rollout lines.
  return rows.flatMap((row) => {
    const item = ItemRow.safeParse(row);
    if (item.success) return [item.data];
    onInvalid();
    return [];
  });
}

function parseItem(json: string): Json | null {
  try {
    return asObject(JSON.parse(json));
  } catch {
    return null;
  }
}

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();
const FAILED_STATUSES = ['failed', 'declined', 'rejected'];

// Paginated history has no per-response token breakdown, so token fields stay null.
function addItem(ctx: EventContext, events: Event[], row: ItemRow, item: Json): void {
  const start = row.started_at_ms ?? row.created_at_ms;
  const end = Math.max(start, row.completed_at_ms ?? row.created_at_ms);
  const id = `codex:${ctx.sessionId}:${row.turn_id}:${row.item_id}`;
  const emit = (fields: EventFields, suffix = '', at = start) => {
    const event = makeEvent(ctx, id + suffix, iso(at), fields);
    events.push(event);
    return event;
  };
  const failed = FAILED_STATUSES.includes(String(item.status));
  // A call, then its result once the item is no longer in progress.
  const tool = (name: string, input: unknown, output: string, isError = failed) => {
    const toolInput = JSON.stringify(input);
    const callFields: EventFields = { type: 'tool_call', role: 'assistant', content: '', toolName: name, toolInput };
    const call = emit({ ...callFields, toolUseId: id }, ':call');
    if (item.status === 'inProgress') return;
    const result: EventFields = { type: 'tool_result', role: 'user', content: output, toolName: name, toolUseId: id };
    emit({ ...result, parentId: call.id, isError }, ':result', end);
  };

  switch (item.type) {
    case 'userMessage': {
      const content = blockText(item.content);
      if (content) emit({ type: 'user_message', role: 'user', content, isMeta: isSetupMessage(content) });
      break;
    }
    case 'agentMessage': {
      const content = nonEmptyString(item.text);
      if (content && item.phase !== 'analysis') emit({ type: 'assistant_message', role: 'assistant', content });
      break;
    }
    case 'plan': {
      const content = nonEmptyString(item.text);
      if (content) emit({ type: 'assistant_message', role: 'assistant', content });
      break;
    }
    case 'commandExecution': {
      const exitFailed = typeof item.exitCode === 'number' && item.exitCode !== 0;
      const input = { cmd: item.command, workdir: item.cwd };
      tool('exec_command', input, blockText(item.aggregatedOutput), failed || exitFailed);
      break;
    }
    case 'fileChange':
      tool('apply_patch', { changes: item.changes }, String(item.status ?? 'completed'));
      break;
    case 'mcpToolCall': {
      const result = asObject(item.result);
      const output = item.error ? blockText(item.error) : blockText(result.content ?? result.structuredContent);
      const isError = failed || item.error != null || result.isError === true;
      tool(`${item.server}.${item.tool}`, item.arguments ?? {}, output, isError);
      break;
    }
    case 'webSearch':
      tool('web_search', { query: item.query, action: item.action }, JSON.stringify(item.results ?? []));
      break;
    case 'imageView':
      tool('view_image', { path: item.path }, '[image]');
      break;
    // Reasoning (including summaries) and internal compaction records are skipped.
  }
}

export function parseHistorySession(src: HistorySource, warn: Warn = () => {}): NormalizedSession | null {
  const { thread } = src;
  const ctx: EventContext = {
    sessionId: src.sessionId,
    model: thread.model ?? null,
    isSidechain: thread.source.includes('subagent'),
  };
  const events: Event[] = [];
  let skipped = 0;
  for (const row of readItems(src, () => skipped++)) {
    const item = parseItem(row.item_json);
    if (item) addItem(ctx, events, row, item);
    else skipped++;
  }
  warnSkipped(warn, src.sessionId, skipped, 'history item(s)');
  events.sort(byTime); // the title falls back to the earliest prompt by time
  return buildSession(
    {
      sessionId: src.sessionId,
      repository: thread.cwd || null,
      agentVersion: thread.cli_version || null,
      model: thread.model ?? null,
      title: nonEmptyString(thread.name) ?? nonEmptyString(thread.title) ?? firstPrompt(events),
      gitBranch: thread.git_branch ?? null,
      startedAt: iso(thread.created_at_ms ?? thread.created_at * 1000),
      sourcePath: src.checkpointKey,
    },
    events,
  );
}
