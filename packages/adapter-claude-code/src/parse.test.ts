import * as path from 'node:path';
import { describe, it, expect } from 'vitest';
import { discoverSessions, parseSession } from './index.js';

const base = path.join(import.meta.dirname, '__fixtures__', 'projects');

describe('discoverSessions', () => {
  it('finds sessions with subagents and skips transient projects', () => {
    const found = discoverSessions(base);
    expect(found.map((s) => s.sessionId).sort()).toEqual(['empty', 's1']);
    const s1 = found.find((s) => s.sessionId === 's1')!;
    expect(s1.subagentPaths).toHaveLength(1);
    expect(s1.customTitlePath).not.toBeNull();
  });
});

describe('parseSession', () => {
  const src = discoverSessions(base).find((s) => s.sessionId === 's1')!;
  const parsed = parseSession(src)!;
  const types = parsed.events.map((e) => e.type);

  it('returns null for a session without conversation', () => {
    const empty = discoverSessions(base).find((s) => s.sessionId === 'empty')!;
    expect(parseSession(empty)).toBeNull();
  });

  it('extracts session metadata', () => {
    expect(parsed.session).toMatchObject({
      id: 's1',
      agent: 'claude-code',
      repository: '/Users/dev/app',
      gitBranch: 'fix/login',
      agentVersion: '2.1.0',
      model: 'claude-opus-5-5',
      title: 'Fix stale login token',
      startedAt: '2026-10-01T10:00:01.000Z',
      endedAt: '2026-10-01T10:00:10.000Z',
    });
  });

  it('keeps conversation, tools and errors; drops thinking, queue ops and non-error system lines', () => {
    expect(types.filter((t) => t === 'user_message')).toHaveLength(4); // u1, u4, u5(meta), subagent
    expect(types.filter((t) => t === 'tool_call')).toHaveLength(2);
    expect(types.filter((t) => t === 'tool_result')).toHaveLength(2);
    expect(types.filter((t) => t === 'system')).toHaveLength(1);
    expect(parsed.events.some((e) => e.content.includes('secret reasoning'))).toBe(false);
    expect(parsed.events.some((e) => e.content === 'ignored')).toBe(false);
  });

  it('marks rejected tool calls, meta messages and images', () => {
    const rejected = parsed.events.find((e) => e.toolUseId === 'toolu_2' && e.type === 'tool_result')!;
    expect(rejected.isError).toBe(true);
    expect(parsed.events.find((e) => e.id === 'u5')!.isMeta).toBe(true);
    expect(parsed.events.find((e) => e.id === 'u4')!.content).toBe('[image]\nLook at this screenshot');
  });

  it('attributes usage once per API message', () => {
    const msg1 = parsed.events.filter((e) => ['a1', 'a2'].includes(e.id.split(':')[0]));
    expect(msg1.map((e) => e.tokensOut)).toEqual([50]); // a1 is thinking-only and dropped; a2 carries usage
    expect(msg1[0].tokensCacheRead).toBe(1000);
  });

  it('links subagent events to the parent session', () => {
    const sub = parsed.events.filter((e) => e.isSidechain);
    expect(sub).toHaveLength(2);
    expect(sub[0].agentId).toBe('abc123');
    expect(sub[0].sessionId).toBe('s1');
  });

  it('sorts events by timestamp across files', () => {
    const ts = parsed.events.map((e) => e.timestamp);
    expect([...ts].sort()).toEqual(ts);
  });
});
