// Rollout files are an internal format. Synthetic fixtures cover the observed
// response_item format and the older event_msg message/usage representation.
import * as os from 'node:os';
import type { Event, NormalizedSession } from '@inner-thoughts/core';
import type { SessionSource, Diagnostic } from './discover.js';
import { object, readRecords, string, type Json } from './jsonl.js';
import { text, isMeta } from './content.js';
import { parseHistorySession } from './history.js';

function toolFailed(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((block) => toolFailed(object(block).text ?? block));
  if (value !== null && typeof value === 'object') {
    const v = object(value);
    return v.isError === true || v.is_error === true ||
      (typeof v.exit_code === 'number' && v.exit_code !== 0) ||
      ['failed', 'declined', 'rejected'].includes(String(v.status)) ||
      toolFailed(v.metadata) || toolFailed(v.value);
  }
  if (typeof value !== 'string') return false;
  if (/^(?:Script failed|Error executing tool|Error parsing function call|Process exited with code [1-9]\d*)\b/m.test(value)) return true;
  // exec can return several JSON results, one per line.
  return value.split('\n').some((line) => {
    try { const parsed: unknown = JSON.parse(line); return typeof parsed === 'object' && toolFailed(parsed); }
    catch { return false; }
  });
}

const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
const usage = (value: unknown) => {
  const u = object(value);
  return {
    input: count(u.input_tokens), output: count(u.output_tokens),
    cached: count(u.cached_input_tokens), written: count(u.cache_write_input_tokens),
  };
};

export function parseSession(src: SessionSource, warn: Diagnostic = () => {}, includeChildRepository: (repository: string | null) => boolean = () => true): NormalizedSession | null {
  let parsed = src.rolloutPath || !src.history ? parseRollout(src) : null;
  if (src.history) {
    let history: NormalizedSession | null = null;
    try { history = parseHistorySession(src, warn); }
    catch { warn('Codex thread history could not be parsed; preserving available rollout events.'); }
    if (!parsed) parsed = history;
    else if (history) {
      // Retain detailed rollout evidence/usage, append the migrated continuation.
      // History rows use different IDs; overlapping records must not be imported twice.
      const boundary = Date.parse(parsed.session.endedAt);
      const tail = history.events.filter((event) => Date.parse(event.timestamp) > boundary);
      // A command can start in the rollout and finish after migration. Reuse
      // its original call when identifiable, so metrics do not count it twice.
      const parents = new Set(tail.map((e) => e.parentId).filter(Boolean));
      const crossingCalls = history.events.filter((event) => parents.has(event.id) && Date.parse(event.timestamp) <= boundary);
      const completed = new Set(parsed.events.filter((e) => e.type === 'tool_result').map((e) => e.toolUseId));
      const matched = new Map<string, Event>();
      const used = new Set<string>();
      const identity = (event: Event) => {
        let input: Json = {};
        try { input = object(JSON.parse(event.toolInput ?? '{}')); } catch { /* raw patch */ }
        return JSON.stringify([event.toolName?.replace(/^functions\./, ''), input.cmd ?? input.command ?? event.toolInput]);
      };
      for (const call of crossingCalls) {
        const original = parsed.events.find((e) => e.type === 'tool_call' && !used.has(e.id) && identity(e) === identity(call)
          && Math.abs(Date.parse(e.timestamp) - Date.parse(call.timestamp)) <= 2000);
        if (original) { matched.set(call.id, original); used.add(original.id); }
        else parsed.events.push(call);
      }
      for (const event of tail) {
        const original = event.parentId ? matched.get(event.parentId) : undefined;
        if (original && completed.has(original.toolUseId)) continue;
        parsed.events.push(original ? { ...event, parentId: original.id, toolUseId: original.toolUseId } : event);
      }
      parsed.session.title = history.session.title ?? parsed.session.title;
      parsed.session.model ??= history.session.model;
      parsed.session.repository ??= history.session.repository;
      parsed.session.gitBranch ??= history.session.gitBranch;
    }
  }
  if (!parsed) return null;
  for (const child of src.children ?? []) {
    const sub = parseSession(child, warn, includeChildRepository);
    if (!sub || !includeChildRepository(sub.session.repository)) continue;
    const childId = (id: string) => `codex:${src.sessionId}:sub:${id}`;
    parsed.events.push(...sub.events.map((e) => ({ ...e, id: childId(e.id), parentId: e.parentId ? childId(e.parentId) : null,
      toolUseId: e.toolUseId ? childId(e.toolUseId) : null, sessionId: src.sessionId, isSidechain: true, agentId: e.agentId ?? child.sessionId })));
  }
  parsed.events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  parsed.session.endedAt = parsed.events.at(-1)!.timestamp;
  // Keep the same checkpoint key even when a formerly empty rollout gets history.
  parsed.session.sourcePath = src.mainPath;
  return parsed;
}

function parseRollout(src: SessionSource): NormalizedSession | null {
  const records = [...readRecords(src.mainPath)];
  const metaRecord = records.find(({ record }) => record.type === 'session_meta')?.record;
  if (!metaRecord) return null;
  const meta = object(metaRecord.payload);
  let cwd = string(meta.cwd);
  let model: string | null = null;
  const events: Event[] = [];
  const seen = new Set<string>();
  const calls = new Map<string, Event>();
  const seenResponses = new Set<string>();
  const mirrored = records.filter(({ record }) => {
    const p = object(record.payload);
    return record.type === 'response_item' && p.type === 'message' && p.channel !== 'analysis' && p.phase !== 'analysis';
  }).map(({ record }) => ({ role: object(record.payload).role, content: text(object(record.payload).content), time: Date.parse(String(record.timestamp)), used: false }));
  // token_count mirrors token_usage_record. Use one representation, never both.
  const hasTotals = records.some(({ record }) => record.type === 'event_msg' &&
    object(record.payload).type === 'token_count' && object(object(record.payload).info).total_token_usage != null);
  let totals = usage(null);
  let lastAssistant: Event | undefined;
  const source = object(meta.source);
  const isSidechain = source.subagent != null || object(meta.thread_source).subagent != null;

  for (const { record, line } of records) {
    const p = object(record.payload);
    const timestamp = string(record.timestamp);
    if (!timestamp || !Number.isFinite(Date.parse(timestamp))) continue;
    if (record.type === 'turn_context') {
      model = string(p.model) ?? model;
      cwd ??= string(p.cwd);
      continue;
    }

    const emit = (fields: Pick<Event, 'type' | 'role' | 'content'> & Partial<Event>, key?: string): Event | undefined => {
      const id = `codex:${src.sessionId}:${key ?? string(p.id) ?? `line-${line}`}`;
      if (seen.has(id)) return;
      seen.add(id);
      const event: Event = {
        id, sessionId: src.sessionId, timestamp, parentId: null,
        toolName: null, toolInput: null, toolUseId: null, isError: false,
        isMeta: false, isSidechain, agentId: isSidechain ? src.sessionId : null,
        model, tokensIn: null, tokensOut: null, tokensCacheRead: null, tokensCacheCreate: null,
        ...fields,
      };
      events.push(event);
      if (event.role === 'assistant') lastAssistant = event;
      return event;
    };

    if (record.type === 'response_item') {
      if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
        if (p.channel === 'analysis' || p.phase === 'analysis') continue;
        const content = text(p.content);
        if (content) emit({ type: p.role === 'user' ? 'user_message' : 'assistant_message', role: p.role, content, isMeta: p.role === 'user' && isMeta(content) });
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const callId = string(p.call_id);
        const input = p.type === 'function_call' ? p.arguments : p.input;
        const event = emit({
          type: 'tool_call', role: 'assistant', content: '', toolName: string(p.name),
          toolUseId: callId, toolInput: typeof input === 'string' ? input : JSON.stringify(input ?? {}),
        }, callId ? `call:${callId}` : undefined);
        if (callId && event) calls.set(callId, event);
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const callId = string(p.call_id);
        const call = callId ? calls.get(callId) : undefined;
        emit({
          type: 'tool_result', role: 'user', content: text(p.output),
          toolUseId: callId, toolName: call?.toolName ?? null, parentId: call?.id ?? null,
          isError: toolFailed(p.output),
        }, callId ? `result:${callId}` : undefined);
      }
      // reasoning and developer/system instructions are intentionally excluded.
    } else if (record.type === 'event_msg') {
      // Completed items and agent/user event messages mirror response_item.
      // Match individual mirrored messages, not an entire role. Mixed-format
      // resumed sessions can have unique legacy messages beside response items.
      const role = p.type === 'user_message' ? 'user' : p.type === 'agent_message' ? 'assistant' : null;
      if (role && p.channel !== 'analysis' && p.phase !== 'analysis') {
        const content = text(p.message) + (Array.isArray(p.images) && p.images.length ? '\n[image]' : '');
        const mirror = mirrored.find((m) => !m.used && m.role === role && m.content.trim() === content.trim() && Math.abs(m.time - Date.parse(timestamp)) <= 2000);
        if (mirror) mirror.used = true;
        else if (content) emit({ type: role === 'user' ? 'user_message' : 'assistant_message', role, content, isMeta: role === 'user' && isMeta(content) });
      } else if ((p.type === 'error' || p.type === 'warning')) {
        emit({ type: 'system', role: 'system', content: text(p.message), isError: p.type === 'error' });
      }
    }

    let delta: ReturnType<typeof usage> | null = null;
    if (hasTotals && record.type === 'event_msg' && p.type === 'token_count') {
      const total = object(p.info).total_token_usage;
      if (total) {
        const next = usage(total);
        delta = usage(null);
        for (const key of ['input', 'output', 'cached', 'written'] as const) {
          delta[key] = Math.max(0, next[key] - totals[key]);
          totals[key] = Math.max(totals[key], next[key]);
        }
      }
    } else if (!hasTotals && record.type === 'token_usage_record') {
      const responseId = string(p.response_id) ?? `line-${line}`;
      if (!seenResponses.has(responseId)) {
        seenResponses.add(responseId);
        delta = usage(p.usage);
      }
    }
    if (delta) {
      const target = lastAssistant ?? emit({ type: 'system', role: 'system', content: 'Token usage', isMeta: true });
      if (target) {
        // Codex input totals include cache hits; the store adds those separately.
        target.tokensIn = (target.tokensIn ?? 0) + Math.max(0, delta.input - delta.cached - delta.written);
        target.tokensOut = (target.tokensOut ?? 0) + delta.output;
        target.tokensCacheRead = (target.tokensCacheRead ?? 0) + delta.cached;
        target.tokensCacheCreate = (target.tokensCacheCreate ?? 0) + delta.written;
      }
    }
  }

  const conversation = events.filter((e) => !e.isMeta && (e.type === 'user_message' || e.type === 'assistant_message'));
  if (!conversation.length) return null;
  events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const firstPrompt = conversation.find((e) => e.type === 'user_message')?.content;
  const start = string(meta.timestamp);
  return {
    session: {
      id: src.sessionId, developer: os.userInfo().username, repository: cwd,
      agent: 'codex', agentVersion: string(meta.cli_version), model,
      // Ingestion redacts the complete title before truncating it, so a secret
      // crossing the display-length boundary cannot escape redaction.
      title: firstPrompt?.replace(/\s+/g, ' ').trim() ?? null,
      gitBranch: string(object(meta.git).branch),
      startedAt: start && Number.isFinite(Date.parse(start)) ? start : events[0].timestamp,
      endedAt: events[events.length - 1].timestamp, outcome: null, status: 'captured', sourcePath: src.mainPath,
    },
    events,
  };
}
