import * as path from 'node:path';
import { describe, it, expect } from 'vitest';
import { discoverCursorSessions, parseCursorSession, parseCursorTimestamp } from './index.js';

const base = path.join(import.meta.dirname, '__fixtures__', 'projects');

describe('parseCursorTimestamp', () => {
  it('converts the local time and UTC offset to ISO', () => {
    expect(parseCursorTimestamp('Monday, Sep 7, 2026, 7:52 PM (UTC-3)')).toBe('2026-09-07T22:52:00.000Z');
    expect(parseCursorTimestamp('Tuesday, Sep 8, 2026, 12:05 AM (UTC+5:30)')).toBe('2026-09-07T18:35:00.000Z');
    expect(parseCursorTimestamp('nope')).toBeNull();
  });
});

describe('discoverCursorSessions', () => {
  it('finds sessions with subagents and skips transient projects', () => {
    const found = discoverCursorSessions(base);
    expect(found.map((s) => s.sessionId).sort()).toEqual(['empty', 's1']);
    expect(found.find((s) => s.sessionId === 's1')!.subagentPaths).toHaveLength(1);
  });
});

describe('parseCursorSession', () => {
  const src = discoverCursorSessions(base).find((s) => s.sessionId === 's1')!;
  const parsed = parseCursorSession(src)!;

  it('returns null for a session without conversation', () => {
    expect(parseCursorSession(discoverCursorSessions(base).find((s) => s.sessionId === 'empty')!)).toBeNull();
  });

  it('extracts session metadata', () => {
    expect(parsed.session).toMatchObject({
      id: 's1',
      agent: 'cursor',
      repository: '/Users/dev/app',
      model: null,
      title: 'Fix the login token bug',
      startedAt: '2026-09-07T22:52:00.000Z',
    });
  });

  it('keeps only the developer query, dropping injected context and redacted text', () => {
    const users = parsed.events.filter((e) => e.type === 'user_message' && !e.isSidechain);
    expect(users.map((e) => e.content)).toEqual(['Fix the login token bug\nit expires too early', 'no, that is wrong']);
    expect(parsed.events.some((e) => e.content === '[REDACTED]')).toBe(false);
  });

  it('emits tool calls, turn errors and subagent events in time order', () => {
    expect(parsed.events.filter((e) => e.type === 'tool_call').map((e) => e.toolName).sort()).toEqual(['Grep', 'Read', 'StrReplace']);
    expect(parsed.events.find((e) => e.isSidechain && e.type === 'tool_call')?.agentId).toBe('abc');
    expect(parsed.events.find((e) => e.type === 'system')).toMatchObject({ isError: true });
    const ts = parsed.events.map((e) => e.timestamp);
    expect(ts).toEqual([...ts].sort());
    expect(new Set(parsed.events.map((e) => e.id)).size).toBe(parsed.events.length);
  });
});
