// Rollout files are an internal format. Synthetic fixtures cover the observed
// response_item format and the older event_msg message/usage representation.
import * as os from 'node:os';
import type { Event, NormalizedSession } from '@inner-thoughts/core';
import type { SessionSource } from './discover.js';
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

export function parseSession(src: SessionSource): NormalizedSession | null {
  if (src.history) return parseHistorySession(src);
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
  const responseRoles = new Set(records.filter(({ record }) => {
    const p = object(record.payload);
    return record.type === 'response_item' && p.type === 'message' && !isMeta(text(p.content));
  }).map(({ record }) => object(record.payload).role));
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
      // Only use legacy message events when that role has no response items.
      const role = p.type === 'user_message' ? 'user' : p.type === 'agent_message' ? 'assistant' : null;
      if (role && !responseRoles.has(role)) {
        const content = text(p.message) + (Array.isArray(p.images) && p.images.length ? '\n[image]' : '');
        if (content) emit({ type: role === 'user' ? 'user_message' : 'assistant_message', role, content, isMeta: role === 'user' && isMeta(content) });
      } else if (p.type === 'error') {
        emit({ type: 'system', role: 'system', content: text(p.message), isError: true });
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
    if (delta && Object.values(delta).some((n) => n > 0)) {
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
