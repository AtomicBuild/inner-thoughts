// Newer Codex versions migrate rollouts into paginated SQLite history. Open
// Codex's databases read-only; the journal remains the only database we write.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import type { Event, NormalizedSession } from '@inner-thoughts/core';
import type { SessionSource } from './discover.js';
import { parentSessionId, type Diagnostic } from './discover.js';
import { object, string } from './jsonl.js';
import { text, isMeta } from './content.js';

export interface HistoryThread {
  id: string;
  cwd: string;
  title: string;
  name?: string | null;
  cli_version?: string;
  model?: string | null;
  git_branch?: string | null;
  source: string;
  created_at: number;
  updated_at: number;
  created_at_ms?: number | null;
  updated_at_ms?: number | null;
}

interface ItemRow {
  turn_id: string;
  item_id: string;
  created_at_ms: number;
  started_at_ms: number | null;
  completed_at_ms: number | null;
  item_json: string;
}

function databasePath(home: string, prefix: string): string | null {
  if (!fs.existsSync(home)) return null;
  const names = fs.readdirSync(home).filter((name) => new RegExp(`^${prefix}_[0-9]+\\.sqlite$`).test(name));
  names.sort((a, b) => Number(b.slice(prefix.length + 1, -7)) - Number(a.slice(prefix.length + 1, -7)));
  return names.length ? path.join(home, names[0]) : null;
}

export function discoverHistory(home: string, warn: Diagnostic = () => {}): SessionSource[] {
  const statePath = databasePath(home, 'state');
  const historyPath = databasePath(home, 'thread_history');
  if (!statePath || !historyPath) return [];
  let state: Database.Database | undefined;
  try {
    state = new Database(statePath, { readonly: true, fileMustExist: true });
    const history = new Database(historyPath, { readonly: true, fileMustExist: true });
    try {
      const threads = state.prepare('SELECT * FROM threads ORDER BY created_at, id').all() as HistoryThread[];
      const stats = history.prepare(`SELECT COUNT(*) AS items, MAX(rollout_ordinal) AS ordinal,
        MAX(updated_at_ordinal) AS revision, MAX(completed_at_ms) AS completed,
        SUM(length(item_json)) AS bytes FROM thread_items WHERE thread_id = ?`);
      const sources: SessionSource[] = [];
      for (const thread of threads) {
        const revision = stats.get(thread.id) as { items: number };
        if (!revision.items) continue;
        // Only catalogued threads are imported, not orphaned history left by
        // deleted sessions. Fingerprints include WAL-visible, per-thread state.
        const fingerprint = 'codex-history-v1:' + createHash('sha256').update(JSON.stringify([thread, revision])).digest('hex');
        sources.push({ sessionId: thread.id, mainPath: `${historyPath}#thread=${thread.id}`, fingerprint, history: { path: historyPath, thread }, parentSessionId: parentSessionId(thread.source) });
      }
      return sources;
    } finally { history.close(); }
  } catch {
    warn('Codex SQLite history could not be read (unsupported schema, unavailable database, or lock). JSONL import will continue.');
    return [];
  } finally { state?.close(); }
}

const iso = (milliseconds: number) => new Date(milliseconds).toISOString();

export function parseHistorySession(src: SessionSource, warn: Diagnostic = () => {}): NormalizedSession | null {
  if (!src.history) return null;
  const { thread } = src.history;
  const db = new Database(src.history.path, { readonly: true, fileMustExist: true });
  let rows: ItemRow[];
  try {
    rows = db.prepare(`SELECT turn_id, item_id, created_at_ms, started_at_ms, completed_at_ms, item_json
      FROM thread_items WHERE thread_id = ? ORDER BY rollout_ordinal, turn_id, item_id`).all(src.sessionId) as ItemRow[];
  } finally { db.close(); }
  const events: Event[] = [];
  const sidechain = /subagent/.test(thread.source);
  for (const row of rows) {
    let item;
    try { item = object(JSON.parse(row.item_json)); } catch { continue; }
    const start = row.started_at_ms ?? row.created_at_ms;
    const end = Math.max(start, row.completed_at_ms ?? row.created_at_ms);
    const baseId = `codex:${src.sessionId}:${row.turn_id}:${row.item_id}`;
    const emit = (fields: Pick<Event, 'type' | 'role' | 'content'> & Partial<Event>, suffix = '', timestamp = start) => {
      const event: Event = {
        id: baseId + suffix, sessionId: src.sessionId, timestamp: iso(timestamp), parentId: null,
        toolName: null, toolInput: null, toolUseId: null, isError: false, isMeta: false,
        isSidechain: sidechain, agentId: sidechain ? src.sessionId : null, model: thread.model ?? null,
        // Paginated history has no per-response input/output token breakdown.
        tokensIn: null, tokensOut: null, tokensCacheRead: null, tokensCacheCreate: null,
        ...fields,
      };
      events.push(event);
      return event;
    };
    const tool = (name: string, input: unknown, output: string, failed = false) => {
      const call = emit({ type: 'tool_call', role: 'assistant', content: '', toolName: name,
        toolInput: JSON.stringify(input), toolUseId: baseId }, ':call');
      if (item.status !== 'inProgress') emit({ type: 'tool_result', role: 'user', content: failed ? `${String(item.status ?? 'failed')}\n${output}` : output,
        toolName: name, toolUseId: baseId, parentId: call.id, isError: failed }, ':result', end);
    };
    const failed = item.status === 'failed' || item.status === 'declined' || item.status === 'rejected';
    switch (item.type) {
      case 'userMessage': {
        const content = text(item.content);
        if (content) emit({ type: 'user_message', role: 'user', content, isMeta: isMeta(content) });
        break;
      }
      case 'agentMessage':
        if (item.phase !== 'analysis' && string(item.text)) emit({ type: 'assistant_message', role: 'assistant', content: String(item.text) });
        break;
      case 'commandExecution':
        tool('exec_command', { cmd: item.command, workdir: item.cwd }, text(item.aggregatedOutput),
          failed || (typeof item.exitCode === 'number' && item.exitCode !== 0));
        break;
      case 'fileChange':
        tool('apply_patch', { changes: item.changes }, String(item.status ?? 'completed'), failed);
        break;
      case 'mcpToolCall': {
        const result = object(item.result);
        tool(`${item.server}.${item.tool}`, item.arguments ?? {}, item.error ? text(item.error) : text(result.content ?? result.structuredContent) || String(item.status ?? ''),
          failed || item.error != null || result.isError === true);
        break;
      }
      case 'webSearch':
        tool('web_search', { query: item.query, action: item.action }, JSON.stringify(item.results ?? []), failed);
        break;
      case 'imageView':
        tool('view_image', { path: item.path }, '[image]', failed);
        break;
      case 'plan':
        emit({ type: 'assistant_message', role: 'assistant', content: text(item.text ?? item.plan), toolName: 'plan' });
        break;
      // Skip reasoning (including summaries) and internal compaction records.
      case 'reasoning':
      case 'contextCompaction':
        break;
      default:
        warn(`Codex history skipped an unsupported item type: ${String(item.type).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 60)}`);
    }
  }
  if (!events.some((e) => !e.isMeta && (e.type === 'user_message' || e.type === 'assistant_message'))) return null;
  events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  return {
    session: {
      id: src.sessionId, agent: 'codex', developer: os.userInfo().username,
      repository: thread.cwd || null, agentVersion: thread.cli_version || null, model: thread.model ?? null,
      title: string(thread.name) ?? string(thread.title) ?? events.find((e) => e.type === 'user_message' && !e.isMeta)?.content ?? null,
      gitBranch: thread.git_branch ?? null, startedAt: iso(thread.created_at_ms ?? thread.created_at * 1000),
      endedAt: events.at(-1)!.timestamp, outcome: null, status: 'captured', sourcePath: src.mainPath,
    },
    events,
  };
}
