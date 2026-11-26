// Event and session construction shared by the rollout and history parsers.
import * as os from 'node:os';
import type { Event, NormalizedSession } from '@inner-thoughts/core';

export type Warn = (message: string) => void;

// Unreadable records are skipped; reporting them makes a Codex format change
// visible instead of looking like a short or empty session.
export function warnSkipped(warn: Warn, sessionId: string, skipped: number, what: string): void {
  if (skipped) warn(`Codex session ${sessionId}: ${skipped} unreadable ${what} skipped`);
}

export type EventFields = Pick<Event, 'type' | 'role' | 'content'> & Partial<Event>;

export interface EventContext {
  sessionId: string;
  model: string | null;
  isSidechain: boolean;
}

export function makeEvent(ctx: EventContext, id: string, timestamp: string, fields: EventFields): Event {
  return {
    id,
    sessionId: ctx.sessionId,
    timestamp,
    parentId: null,
    toolName: null,
    toolInput: null,
    toolUseId: null,
    isError: false,
    isMeta: false,
    isSidechain: ctx.isSidechain,
    agentId: ctx.isSidechain ? ctx.sessionId : null,
    model: ctx.model,
    tokensIn: null,
    tokensOut: null,
    tokensCacheRead: null,
    tokensCacheCreate: null,
    ...fields,
  };
}

export const byTime = (a: Event, b: Event) => Date.parse(a.timestamp) - Date.parse(b.timestamp);

const isConversation =(e: Event) => !e.isMeta && (e.type === 'user_message' || e.type === 'assistant_message');

export const firstPrompt = (events: Event[]): string | null =>
  events.find((e) => isConversation(e) && e.type === 'user_message')?.content ?? null;

export interface SessionFields {
  sessionId: string;
  repository: string | null;
  agentVersion: string | null;
  model: string | null;
  title: string | null;
  gitBranch: string | null;
  startedAt: string | null; // null: use the first event
  sourcePath: string;
}

// Null when nothing but setup or tool records remain: not worth a session.
export function buildSession(fields: SessionFields, events: Event[]): NormalizedSession | null {
  if (!events.some(isConversation)) return null;
  events.sort(byTime);
  return {
    session: {
      id: fields.sessionId,
      developer: os.userInfo().username,
      repository: fields.repository,
      agent: 'codex',
      agentVersion: fields.agentVersion,
      model: fields.model,
      title: fields.title,
      gitBranch: fields.gitBranch,
      startedAt: fields.startedAt ?? events[0].timestamp,
      endedAt: events[events.length - 1].timestamp,
      outcome: null,
      status: 'captured',
      sourcePath: fields.sourcePath,
    },
    events,
  };
}
