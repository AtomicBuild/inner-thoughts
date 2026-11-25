// Parser for Claude Code transcripts (~/.claude/projects/**/*.jsonl).
// The file format is not a stable contract: every shape assumed here is
// covered by a fixture in src/__fixtures__ so a format change breaks a test
// instead of silently dropping events.
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { Event, NormalizedSession, Session } from '@inner-thoughts/core';
import type { SessionSource } from './discover.js';

type Json = Record<string, unknown>;

interface ContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: string | ContentBlock[];
  is_error?: boolean;
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface Message {
  role?: string;
  content?: string | ContentBlock[];
  model?: string;
  id?: string;
  usage?: Usage;
}

function readJsonl(file: string): Json[] {
  const out: Json[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Json);
    } catch {
      // Truncated last line of a session still being written. Skip it.
    }
  }
  return out;
}

function blockText(content: string | ContentBlock[] | undefined): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  return content
    .map((b) => (b.type === 'text' ? (b.text ?? '') : b.type === 'image' ? '[image]' : ''))
    .filter(Boolean)
    .join('\n');
}

interface ParseState {
  sessionId: string;
  events: Event[];
  seenMessageIds: Set<string>;
  models: Map<string, number>;
  cwd: string | null;
  gitBranch: string | null;
  version: string | null;
  titles: string[];
}

type EventBase = Omit<Event, 'id' | 'type' | 'role' | 'content'>;

function pushRecord(st: ParseState, rec: Json, agentId: string | null): void {
  const type = rec.type as string | undefined;
  if (type === 'custom-title' && typeof rec.customTitle === 'string') st.titles.push(rec.customTitle);
  if (type === 'ai-title' && typeof rec.aiTitle === 'string') st.titles.push(rec.aiTitle);
  if (type !== 'user' && type !== 'assistant' && type !== 'system') return;

  const uuid = rec.uuid as string | undefined;
  const timestamp = rec.timestamp as string | undefined;
  if (!uuid || !timestamp) return;

  st.cwd ??= (rec.cwd as string | undefined) ?? null;
  st.gitBranch ??= (rec.gitBranch as string | undefined) ?? null;
  st.version ??= (rec.version as string | undefined) ?? null;

  const base: EventBase = {
    sessionId: st.sessionId,
    timestamp,
    parentId: (rec.parentUuid as string | null | undefined) ?? null,
    isSidechain: Boolean(rec.isSidechain),
    agentId,
    isMeta: Boolean(rec.isMeta),
    toolName: null,
    toolInput: null,
    toolUseId: null,
    isError: false,
    model: null,
    tokensIn: null,
    tokensOut: null,
    tokensCacheRead: null,
    tokensCacheCreate: null,
  };

  if (type === 'system') {
    const level = rec.level as string | undefined;
    if (level !== 'error' && level !== 'warning') return;
    st.events.push({
      ...base,
      id: uuid,
      type: 'system',
      role: 'system',
      content: String(rec.content ?? ''),
      isError: level === 'error',
    });
    return;
  }

  const message = rec.message as Message | undefined;
  if (!message) return;

  if (type === 'user') {
    const content = message.content;
    if (typeof content === 'string') {
      st.events.push({ ...base, id: uuid, type: 'user_message', role: 'user', content });
      return;
    }
    if (!Array.isArray(content)) return;
    const text = blockText(content);
    let i = 0;
    for (const b of content) {
      if (b.type === 'tool_result') {
        st.events.push({
          ...base,
          id: `${uuid}:${i++}`,
          type: 'tool_result',
          role: 'user',
          content: blockText(b.content),
          toolUseId: b.tool_use_id ?? null,
          isError: Boolean(b.is_error),
        });
      }
    }
    if (text) st.events.push({ ...base, id: i ? `${uuid}:${i}` : uuid, type: 'user_message', role: 'user', content: text });
    return;
  }

  // assistant: one JSONL line per content block, all sharing message.id and usage.
  const model = message.model ?? null;
  if (model) st.models.set(model, (st.models.get(model) ?? 0) + 1);
  // Usage goes on the first *emitted* event of the message; a thinking-only
  // line is dropped and must not consume it.
  const firstForMessage = message.id ? !st.seenMessageIds.has(message.id) : true;
  const usage = firstForMessage ? message.usage : undefined;
  const markSeen = () => {
    if (message.id) st.seenMessageIds.add(message.id);
  };
  const usageFields = {
    model,
    tokensIn: usage?.input_tokens ?? null,
    tokensOut: usage?.output_tokens ?? null,
    tokensCacheRead: usage?.cache_read_input_tokens ?? null,
    tokensCacheCreate: usage?.cache_creation_input_tokens ?? null,
  };
  const content = message.content;
  if (typeof content === 'string') {
    st.events.push({ ...base, ...usageFields, id: uuid, type: 'assistant_message', role: 'assistant', content });
    markSeen();
    return;
  }
  if (!Array.isArray(content)) return;
  let i = 0;
  let usageAttached = false;
  for (const b of content) {
    // Internal reasoning is not analyzed (PRD 5E): thinking blocks are dropped.
    if (b.type === 'thinking' || b.type === 'redacted_thinking') continue;
    const id = content.length === 1 ? uuid : `${uuid}:${i}`;
    i++;
    if (b.type === 'text' && !b.text) continue;
    const u = usageAttached ? { model } : usageFields;
    usageAttached = true;
    markSeen();
    if (b.type === 'text') {
      st.events.push({ ...base, ...u, id, type: 'assistant_message', role: 'assistant', content: b.text ?? '' });
    } else if (b.type === 'tool_use') {
      st.events.push({
        ...base,
        ...u,
        id,
        type: 'tool_call',
        role: 'assistant',
        content: '',
        toolName: b.name ?? null,
        toolInput: JSON.stringify(b.input ?? {}),
        toolUseId: b.id ?? null,
      });
    }
  }
}

function agentIdFromPath(p: string): string | null {
  const m = /agent-([a-z0-9]+)\.jsonl$/.exec(p);
  return m ? m[1] : null;
}

export function parseSession(src: SessionSource): NormalizedSession | null {
  const st: ParseState = {
    sessionId: src.sessionId,
    events: [],
    seenMessageIds: new Set(),
    models: new Map(),
    cwd: null,
    gitBranch: null,
    version: null,
    titles: [],
  };
  for (const rec of readJsonl(src.mainPath)) pushRecord(st, rec, null);
  for (const sub of src.subagentPaths) {
    const agentId = agentIdFromPath(sub);
    for (const rec of readJsonl(sub)) pushRecord(st, rec, agentId);
  }
  if (src.customTitlePath) {
    try {
      const t = JSON.parse(fs.readFileSync(src.customTitlePath, 'utf8')) as { customTitle?: string };
      if (t.customTitle) st.titles.push(t.customTitle);
    } catch {
      // ignore unreadable title file
    }
  }

  const conversation = st.events.filter((e) => e.type === 'user_message' || e.type === 'assistant_message');
  if (conversation.length === 0) return null;

  st.events.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
  let model: string | null = null;
  let best = 0;
  for (const [m, n] of st.models) {
    if (n > best) {
      best = n;
      model = m;
    }
  }

  const session: Session = {
    id: src.sessionId,
    developer: os.userInfo().username,
    repository: st.cwd,
    agent: 'claude-code',
    agentVersion: st.version,
    model,
    title: st.titles.at(-1) ?? null,
    gitBranch: st.gitBranch,
    startedAt: st.events[0].timestamp,
    endedAt: st.events[st.events.length - 1].timestamp,
    outcome: null,
    status: 'captured',
    sourcePath: src.mainPath,
  };
  return { session, events: st.events };
}
