import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { object, readRecords, string } from './jsonl.js';
import { discoverHistory, type HistoryThread } from './history.js';

export interface SessionSource {
  sessionId: string;
  mainPath: string;
  fingerprint?: string;
  history?: { path: string; thread: HistoryThread };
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

export function discoverSessions(home = codexHome()): SessionSource[] {
  const sessions = new Map<string, SessionSource>();
  for (const dir of ['sessions', 'archived_sessions']) {
    for (const mainPath of files(path.join(home, dir))) {
      // IDs come from metadata: resumed rollout filenames can contain multiple UUIDs.
      let sessionId: string | null = null;
      for (const { record, line } of readRecords(mainPath)) {
        if (record.type === 'session_meta') {
          sessionId = string(object(record.payload).id);
          break;
        }
        if (line >= 20) break;
      }
      if (!sessionId) continue;
      const previous = sessions.get(sessionId);
      // A copy may exist in both locations. Import the latest one only.
      if (!previous || fs.statSync(mainPath).mtimeMs > fs.statSync(previous.mainPath).mtimeMs) {
        sessions.set(sessionId, { sessionId, mainPath });
      }
    }
  }
  for (const src of discoverHistory(home)) {
    // Preserve complete rollouts where present, and fill in migrated histories.
    if (!sessions.has(src.sessionId)) sessions.set(src.sessionId, src);
  }
  return [...sessions.values()];
}
