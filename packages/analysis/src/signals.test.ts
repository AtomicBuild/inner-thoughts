import { describe, expect, it } from 'vitest';
import type { Event } from '@inner-thoughts/core';
import { computeSignals } from './signals.js';

let n = 0;
const ev = (p: Partial<Event>): Event => ({
  id: `e${++n}`,
  sessionId: 's',
  type: 'user_message',
  role: 'user',
  timestamp: new Date(2026, 0, 1, 10, n).toISOString(),
  content: '',
  parentId: null,
  toolName: null,
  toolInput: null,
  toolUseId: null,
  isError: false,
  isMeta: false,
  isSidechain: false,
  agentId: null,
  model: null,
  tokensIn: null,
  tokensOut: null,
  tokensCacheRead: null,
  tokensCacheCreate: null,
  ...p,
});
const tool = (name: string, input: unknown, isError = false): Event[] => [
  ev({ type: 'tool_call', role: 'assistant', toolName: name, toolInput: JSON.stringify(input), toolUseId: `t${n}` }),
  ev({ type: 'tool_result', role: 'user', isError, content: isError ? 'Error: boom' : 'ok' }),
];

describe('computeSignals trivial gate', () => {
  it('flags a pure Q&A session as trivial', () => {
    const s = computeSignals([ev({ content: 'tenho crédito?' }), ev({ type: 'assistant_message', role: 'assistant', content: 'não sei' })]);
    expect(s.trivial).toBe(true);
    expect(s.complicated).toBe(false);
  });

  it('flags two clean read-only tool calls as trivial', () => {
    const s = computeSignals([ev({ content: 'olha isso' }), ...tool('Read', { file_path: 'a.ts' }), ...tool('Bash', { command: 'ls' })]);
    expect(s.trivial).toBe(true);
  });

  it('is not trivial once a file is edited, even with few calls', () => {
    const s = computeSignals([ev({ content: 'muda' }), ...tool('Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' })]);
    expect(s.filesChanged).toEqual(['a.ts']);
    expect(s.trivial).toBe(false);
  });

  it('is not trivial when a tool call errors', () => {
    const s = computeSignals([ev({ content: 'roda' }), ...tool('Bash', { command: 'pytest' }, true)]);
    expect(s.toolErrors).toBe(1);
    expect(s.trivial).toBe(false);
  });
});
