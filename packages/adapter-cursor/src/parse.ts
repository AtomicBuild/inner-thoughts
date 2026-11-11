// Parser for Cursor agent transcripts (~/.cursor/projects/*/agent-transcripts).
// The format is thinner than Claude Code's and not a stable contract:
//  - no per-record timestamps (only a <timestamp> tag inside user messages),
//  - no tool results, token usage, model or cwd,
//  - assistant reasoning text is replaced by "[REDACTED]".
// Every shape assumed here is covered by a fixture in src/__fixtures__.
import * as fs from 'node:fs';
import * as os from 'node:os';
import type { Event, NormalizedSession, Session } from '@inner-thoughts/core';
import { decodeProjectPath, type CursorSessionSource } from './discover.js';

type Json = Record<string, unknown>;

interface ContentBlock {
  type: string;
  text?: string;
  name?: string;
  input?: unknown;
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "Monday, Sep 7, 2026, 7:52 PM (UTC-3)" → ISO string
export function parseCursorTimestamp(text: string): string | null {
  const m = /(\w{3}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) (AM|PM) \(UTC([+-]\d{1,2})(?::(\d{2}))?\)/.exec(text);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]);
  if (month < 0) return null;
  let hour = Number(m[4]) % 12;
  if (m[6] === 'PM') hour += 12;
  const offsetH = Number(m[7]);
  const offsetMin = (Math.abs(offsetH) * 60 + Number(m[8] ?? 0)) * (m[7].startsWith('-') ? -1 : 1);
  const ms = Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offsetMin * 60000;
  return new Date(ms).toISOString();
}

// The developer's words live in <user_query>. Everything else Cursor injects
// (attached diffs, skills, image listings) is context, not conversation.
function userText(raw: string): { text: string; timestamp: string | null } {
  const ts = /<timestamp>([\s\S]*?)<\/timestamp>/.exec(raw);
  const timestamp = ts ? parseCursorTimestamp(ts[1]) : null;
  const q = /<user_query>([\s\S]*?)<\/user_query>/.exec(raw);
  if (q) return { text: q[1].trim(), timestamp };
  const stripped = raw
    .replace(/<(\w+)>[\s\S]*?<\/\1>/g, '')
    .replace(/\[Image\]/g, '')
    .trim();
  return { text: stripped, timestamp };
}

interface ParseState {
  sessionId: string;
  events: Event[];
  clock: number; // ms since epoch of the latest known time
  seq: number;
}

function pushRecord(st: ParseState, rec: Json, agentId: string | null, fileKey: string): void {
  // Records carry no timestamp: events inherit the last known one, offset by
  // 1 ms per event so ordering is stable.
  const stamp = (known: string | null): string => {
    if (known) st.clock = Math.max(st.clock, Date.parse(known));
    else st.clock += 1;
    return new Date(st.clock).toISOString();
  };
  const base = (timestamp: string): Omit<Event, 'id' | 'type' | 'role' | 'content'> => ({
    sessionId: st.sessionId,
    timestamp,
    parentId: null,
    isSidechain: agentId !== null,
    agentId,
    isMeta: false,
    toolName: null,
    toolInput: null,
    toolUseId: null,
    isError: false,
    model: null,
    tokensIn: null,
    tokensOut: null,
    tokensCacheRead: null,
    tokensCacheCreate: null,
  });
  const nextId = () => `${fileKey}:${st.seq++}`;

  if (rec.type === 'turn_ended') {
    if (rec.status === 'error' && typeof rec.error === 'string') {
      st.events.push({ ...base(stamp(null)), id: nextId(), type: 'system', role: 'system', content: rec.error, isError: true });
    }
    return;
  }

  const role = rec.role as string | undefined;
  const content = (rec.message as { content?: string | ContentBlock[] } | undefined)?.content;
  if ((role !== 'user' && role !== 'assistant') || content == null) return;
  const blocks: ContentBlock[] = typeof content === 'string' ? [{ type: 'text', text: content }] : content;

  for (const b of blocks) {
    if (role === 'user' && b.type === 'text') {
      const { text, timestamp } = userText(b.text ?? '');
      if (!text) {
        if (timestamp) stamp(timestamp);
        continue;
      }
      st.events.push({ ...base(stamp(timestamp)), id: nextId(), type: 'user_message', role: 'user', content: text });
    } else if (role === 'assistant' && b.type === 'text') {
      const text = (b.text ?? '').trim();
      if (!text || text === '[REDACTED]') continue;
      st.events.push({ ...base(stamp(null)), id: nextId(), type: 'assistant_message', role: 'assistant', content: text });
    } else if (role === 'assistant' && b.type === 'tool_use') {
      const id = nextId();
      st.events.push({
        ...base(stamp(null)),
        id,
        type: 'tool_call',
        role: 'assistant',
        content: '',
        toolName: b.name ?? null,
        toolInput: JSON.stringify(b.input ?? {}),
        toolUseId: id,
      });
    }
  }
}

export function parseCursorSession(src: CursorSessionSource): NormalizedSession | null {
  const mainStat = fs.statSync(src.mainPath);
  const mainRecords = readJsonl(src.mainPath);
  // Anchor the clock on the first timestamp in the transcript so events that
  // precede it (injected context) do not sort before the session start.
  const firstStamp = /<timestamp>([^<]*)<\/timestamp>/.exec(fs.readFileSync(src.mainPath, 'utf8'));
  const anchor = firstStamp ? parseCursorTimestamp(firstStamp[1]) : null;
  const startMs = anchor ? Date.parse(anchor) : ((mainStat.birthtimeMs || mainStat.mtimeMs) as number);
  const st: ParseState = { sessionId: src.sessionId, events: [], clock: startMs, seq: 0 };

  for (const rec of mainRecords) pushRecord(st, rec, null, 'm');
  for (const sub of src.subagentPaths) {
    const agentId = /([^/\\]+)\.jsonl$/.exec(sub)?.[1] ?? null;
    st.clock = Math.min(st.clock, startMs); // subagents restart from the session's start
    for (const rec of readJsonl(sub)) pushRecord(st, rec, agentId, agentId ?? 's');
  }

  const conversation = st.events.filter((e) => e.type === 'user_message' || e.type === 'assistant_message');
  if (conversation.length === 0) return null;

  st.events.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
  const firstUser = st.events.find((e) => e.type === 'user_message' && !e.isSidechain);
  const title = firstUser ? firstUser.content.split('\n')[0].trim().slice(0, 80) || null : null;

  const session: Session = {
    id: src.sessionId,
    developer: os.userInfo().username,
    repository: decodeProjectPath(src.projectName),
    agent: 'cursor',
    agentVersion: null,
    model: null,
    title,
    gitBranch: null,
    startedAt: st.events[0].timestamp,
    endedAt: new Date(Math.max(mainStat.mtimeMs, Date.parse(st.events[st.events.length - 1].timestamp))).toISOString(),
    outcome: null,
    status: 'captured',
    sourcePath: src.mainPath,
  };
  return { session, events: st.events };
}
