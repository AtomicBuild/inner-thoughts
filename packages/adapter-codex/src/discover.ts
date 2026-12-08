import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { object, readRecords, string } from './jsonl.js';
import { discoverHistory, type HistoryThread } from './history.js';

export interface SessionSource {
  sessionId: string;
  mainPath: string;
  fingerprint?: string;
  history?: { path: string; thread: HistoryThread };
  rolloutPath?: string;
  parentSessionId?: string;
  children?: SessionSource[];
}

export type Diagnostic = (message: string) => void;

export function parentSessionId(source: unknown): string | undefined {
  if (typeof source === 'string') {
    try { source = JSON.parse(source); } catch { return undefined; }
  }
  const subagent = object(object(source).subagent);
  return string(object(subagent.thread_spawn).parent_thread_id) ?? string(subagent.parent_thread_id) ?? undefined;
}

export function codexHome(): string {
  return process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
}

function* files(dir: string): Generator<string> {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(file);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield file;
  }
}

export function discoverSessions(home = codexHome(), warn: Diagnostic = () => {}): SessionSource[] {
  const sessions = new Map<string, SessionSource>();
  for (const dir of ['sessions', 'archived_sessions']) {
    for (const mainPath of files(path.join(home, dir))) {
      // IDs come from metadata: resumed rollout filenames can contain multiple UUIDs.
      let sessionId: string | null = null;
      let parent: string | undefined;
      for (const { record, line } of readRecords(mainPath)) {
        if (record.type === 'session_meta') {
          sessionId = string(object(record.payload).id);
          parent = parentSessionId(object(record.payload).source) ?? parentSessionId(object(record.payload).thread_source);
          break;
        }
        if (line >= 20) break;
      }
      if (!sessionId) continue;
      const previous = sessions.get(sessionId);
      // A copy may exist in both locations. Import the latest one only.
      if (!previous || fs.statSync(mainPath).mtimeMs > fs.statSync(previous.mainPath).mtimeMs) {
        sessions.set(sessionId, { sessionId, mainPath, rolloutPath: mainPath, parentSessionId: parent });
      }
    }
  }
  for (const src of discoverHistory(home, warn)) {
    const rollout = sessions.get(src.sessionId);
    if (rollout) {
      rollout.history = src.history;
      rollout.fingerprint = src.fingerprint;
      rollout.parentSessionId ??= src.parentSessionId;
    } else sessions.set(src.sessionId, src);
  }
  const roots: SessionSource[] = [];
  for (const src of sessions.values()) {
    let ancestor = src.parentSessionId;
    const seen = new Set([src.sessionId]);
    let cycle = false;
    while (ancestor && sessions.has(ancestor)) {
      if (seen.has(ancestor)) { cycle = true; break; }
      seen.add(ancestor);
      ancestor = sessions.get(ancestor)?.parentSessionId;
    }
    const parent = src.parentSessionId ? sessions.get(src.parentSessionId) : undefined;
    if (parent && !cycle) (parent.children ??= []).push(src);
    else roots.push(src);
  }
  const fingerprint = (src: SessionSource): string => {
    const file = src.rolloutPath ? fs.statSync(src.rolloutPath) : null;
    return createHash('sha256').update(JSON.stringify(['codex-v3', src.rolloutPath, file?.size, file?.mtimeMs, src.fingerprint,
      (src.children ?? []).map(fingerprint)])).digest('hex');
  };
  for (const src of roots) src.fingerprint = fingerprint(src);
  return roots;
}
