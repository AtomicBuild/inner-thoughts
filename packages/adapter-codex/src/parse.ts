// Rollout files are an internal format. Synthetic fixtures cover the observed
// response_item format and the older event_msg message/usage representation.
import type { Event, NormalizedSession } from '@inner-thoughts/core';
import type { RolloutSource, SessionSource } from './discover.js';
import { asObject, nonEmptyString, readRecords, type Json } from './jsonl.js';
import { blockText, isSetupMessage } from './content.js';
import { parseHistorySession } from './history.js';
import { buildSession, firstPrompt, makeEvent, warnSkipped, type EventFields, type Warn } from './session.js';

const FAILURE_PREFIXES = [
  'Script failed',
  'Error executing tool',
  'Error parsing function call',
  'Process exited with code [1-9]\\d*',
];
const FAILURE_TEXT = new RegExp(`^(?:${FAILURE_PREFIXES.join('|')})\\b`, 'm');

// Tool outputs are strings, content blocks or JSON results; any of them can report failure.
function toolFailed(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((block) => toolFailed(asObject(block).text ?? block));
  if (value !== null && typeof value === 'object') {
    const v = asObject(value);
    return (
      v.isError === true ||
      v.is_error === true ||
      (typeof v.exit_code === 'number' && v.exit_code !== 0) ||
      ['failed', 'declined', 'rejected'].includes(String(v.status)) ||
      toolFailed(v.metadata) ||
      toolFailed(v.value)
    );
  }
  if (typeof value !== 'string') return false;
  if (FAILURE_TEXT.test(value)) return true;
  // exec can return several JSON results, one per line.
  return value.split('\n').some((line) => {
    try {
      const parsed: unknown = JSON.parse(line);
      return typeof parsed === 'object' && toolFailed(parsed);
    } catch {
      return false;
    }
  });
}

interface Usage {
  input: number;
  output: number;
  cached: number;
  written: number;
}
const USAGE_KEYS = ['input', 'output', 'cached', 'written'] as const;
const tokenCount = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
function readUsage(value: unknown): Usage {
  const u = asObject(value);
  return {
    input: tokenCount(u.input_tokens),
    output: tokenCount(u.output_tokens),
    cached: tokenCount(u.cached_input_tokens),
    written: tokenCount(u.cache_write_input_tokens),
  };
}

// One timestamped record from the rollout file.
interface RolloutRecord {
  type: unknown;
  payload: Json;
  timestamp: string;
  line: number;
}

interface RolloutState {
  sessionId: string;
  isSidechain: boolean;
  model: string | null;
  cwd: string | null;
  events: Event[];
  seenIds: Set<string>;
  calls: Map<string, Event>; // by call_id, to link results to their call
  // Codex writes messages both as response_item and as event_msg. The legacy
  // event_msg copy is only used for a role that has no response_item messages.
  responseRoles: Set<unknown>;
  // token_count (cumulative totals) mirrors token_usage_record (per response).
  // Use one representation, never both.
  usesTotals: boolean;
  totals: Usage;
  seenResponses: Set<string>;
  lastAssistant: Event | undefined;
}

// Duplicate records (the same id written twice) are emitted once.
function emit(st: RolloutState, rec: RolloutRecord, fields: EventFields, key?: string): Event | undefined {
  const id = `codex:${st.sessionId}:${key ?? nonEmptyString(rec.payload.id) ?? `line-${rec.line}`}`;
  if (st.seenIds.has(id)) return undefined;
  st.seenIds.add(id);
  const event = makeEvent(st, id, rec.timestamp, fields);
  st.events.push(event);
  if (event.role === 'assistant') st.lastAssistant = event;
  return event;
}

function emitMessage(st: RolloutState, rec: RolloutRecord, role: 'user' | 'assistant', content: string): void {
  if (!content) return;
  const type = role === 'user' ? 'user_message' : 'assistant_message';
  emit(st, rec, { type, role, content, isMeta: role === 'user' && isSetupMessage(content) });
}

// Reasoning and developer/system instructions are intentionally excluded.
function handleResponseItem(st: RolloutState, rec: RolloutRecord): void {
  const p = rec.payload;
  if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
    if (p.channel === 'analysis' || p.phase === 'analysis') return;
    emitMessage(st, rec, p.role, blockText(p.content));
  } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
    const callId = nonEmptyString(p.call_id);
    const input = p.type === 'function_call' ? p.arguments : p.input;
    const toolInput = typeof input === 'string' ? input : JSON.stringify(input ?? {});
    const call = emit(st, rec, {
      type: 'tool_call',
      role: 'assistant',
      content: '',
      toolName: nonEmptyString(p.name),
      toolUseId: callId,
      toolInput,
    }, callId ? `call:${callId}` : undefined);
    if (callId && call) st.calls.set(callId, call);
  } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
    const callId = nonEmptyString(p.call_id);
    const call = callId ? st.calls.get(callId) : undefined;
    emit(st, rec, {
      type: 'tool_result',
      role: 'user',
      content: blockText(p.output),
      toolUseId: callId,
      toolName: call?.toolName ?? null,
      parentId: call?.id ?? null,
      isError: toolFailed(p.output),
    }, callId ? `result:${callId}` : undefined);
  }
}

function handleEventMessage(st: RolloutState, rec: RolloutRecord): void {
  const p = rec.payload;
  const role = p.type === 'user_message' ? 'user' : p.type === 'agent_message' ? 'assistant' : null;
  if (role && !st.responseRoles.has(role)) {
    const images = Array.isArray(p.images) && p.images.length ? '\n[image]' : '';
    emitMessage(st, rec, role, blockText(p.message) + images);
  } else if (p.type === 'error') {
    emit(st, rec, { type: 'system', role: 'system', content: blockText(p.message), isError: true });
  }
}

// Tokens this record adds, or null when it carries no (new) usage.
function usageDelta(st: RolloutState, rec: RolloutRecord): Usage | null {
  const p = rec.payload;
  if (st.usesTotals && rec.type === 'event_msg' && p.type === 'token_count') {
    const total = asObject(p.info).total_token_usage;
    if (!total) return null;
    const next = readUsage(total);
    const delta = readUsage(null);
    for (const key of USAGE_KEYS) {
      delta[key] = Math.max(0, next[key] - st.totals[key]);
      st.totals[key] = Math.max(st.totals[key], next[key]);
    }
    return delta;
  }
  if (!st.usesTotals && rec.type === 'token_usage_record') {
    const responseId = nonEmptyString(p.response_id) ?? `line-${rec.line}`;
    if (st.seenResponses.has(responseId)) return null;
    st.seenResponses.add(responseId);
    return readUsage(p.usage);
  }
  return null;
}

// Usage is attributed to the latest assistant event, or to a meta event before the first one.
function addUsage(st: RolloutState, rec: RolloutRecord, delta: Usage): void {
  if (!USAGE_KEYS.some((key) => delta[key] > 0)) return;
  const target = st.lastAssistant
    ?? emit(st, rec, { type: 'system', role: 'system', content: 'Token usage', isMeta: true });
  if (!target) return;
  // Codex input totals include cache hits; the store adds those separately.
  target.tokensIn = (target.tokensIn ?? 0) + Math.max(0, delta.input - delta.cached - delta.written);
  target.tokensOut = (target.tokensOut ?? 0) + delta.output;
  target.tokensCacheRead = (target.tokensCacheRead ?? 0) + delta.cached;
  target.tokensCacheCreate = (target.tokensCacheCreate ?? 0) + delta.written;
}

// Settings that depend on the whole file are decided before the first record.
function initialState(sessionId: string, meta: Json, records: Json[]): RolloutState {
  const items = records.map((record) => ({ type: record.type, payload: asObject(record.payload) }));
  const isResponseMessage = ({ type, payload }: (typeof items)[number]) =>
    type === 'response_item' && payload.type === 'message' && !isSetupMessage(blockText(payload.content));
  const isTotals = ({ type, payload }: (typeof items)[number]) =>
    type === 'event_msg' && payload.type === 'token_count' && asObject(payload.info).total_token_usage != null;
  return {
    sessionId,
    isSidechain: asObject(meta.source).subagent != null || asObject(meta.thread_source).subagent != null,
    model: null,
    cwd: nonEmptyString(meta.cwd),
    events: [],
    seenIds: new Set(),
    calls: new Map(),
    responseRoles: new Set(items.filter(isResponseMessage).map(({ payload }) => payload.role)),
    usesTotals: items.some(isTotals),
    totals: readUsage(null),
    seenResponses: new Set(),
    lastAssistant: undefined,
  };
}

function parseRollout(src: RolloutSource, warn: Warn): NormalizedSession | null {
  let skipped = 0;
  const records = [...readRecords(src.path, () => skipped++)];
  warnSkipped(warn, src.sessionId, skipped, 'line(s)');
  const metaRecord = records.find(({ record }) => record.type === 'session_meta')?.record;
  if (!metaRecord) return null;
  const meta = asObject(metaRecord.payload);
  const st = initialState(src.sessionId, meta, records.map(({ record }) => record));

  for (const { record, line } of records) {
    const timestamp = nonEmptyString(record.timestamp);
    if (!timestamp || !Number.isFinite(Date.parse(timestamp))) continue;
    const rec: RolloutRecord = { type: record.type, payload: asObject(record.payload), timestamp, line };
    if (rec.type === 'turn_context') {
      st.model = nonEmptyString(rec.payload.model) ?? st.model;
      st.cwd ??= nonEmptyString(rec.payload.cwd);
      continue;
    }
    if (rec.type === 'response_item') handleResponseItem(st, rec);
    else if (rec.type === 'event_msg') handleEventMessage(st, rec);
    const delta = usageDelta(st, rec);
    if (delta) addUsage(st, rec, delta);
  }

  const start = nonEmptyString(meta.timestamp);
  return buildSession(
    {
      sessionId: src.sessionId,
      repository: st.cwd,
      agentVersion: nonEmptyString(meta.cli_version),
      model: st.model,
      // Whitespace is collapsed here; ingestion redacts the complete title before
      // truncating it, so a secret crossing the length limit cannot escape redaction.
      title: firstPrompt(st.events)?.replace(/\s+/g, ' ').trim() ?? null,
      gitBranch: nonEmptyString(asObject(meta.git).branch),
      startedAt: start && Number.isFinite(Date.parse(start)) ? start : null,
      sourcePath: src.checkpointKey,
    },
    st.events,
  );
}

// `warn` receives problems that do not stop the import, such as unreadable records.
export function parseSession(src: SessionSource, warn: Warn = () => {}): NormalizedSession | null {
  return src.kind === 'history' ? parseHistorySession(src, warn) : parseRollout(src, warn);
}
