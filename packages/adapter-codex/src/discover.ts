import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { asObject, nonEmptyString, readRecords } from './jsonl.js';
import { discoverHistory, type HistoryThread } from './history.js';

// A session stored as a rollout file (sessions/, archived_sessions/).
export interface RolloutSource {
  kind: 'rollout';
  sessionId: string;
  path: string;
  checkpointKey: string; // the file path
}

// A session migrated into Codex's SQLite history (thread_history_<n>.sqlite).
export interface HistorySource {
  kind: 'history';
  sessionId: string;
  databasePath: string;
  thread: HistoryThread;
  checkpointKey: string; // `<databasePath>#thread=<id>`: one database holds many sessions
  fingerprint: string; // changes whenever the thread or its items change
}

export type SessionSource = RolloutSource | HistorySource;

export function codexHome(): string {
  return process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
}

function* rolloutFiles(dir: string): Generator<string> {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* rolloutFiles(file);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield file;
  }
}

// IDs come from metadata: resumed rollout filenames can contain multiple UUIDs.
function rolloutSessionId(file: string): string | null {
  for (const { record, line } of readRecords(file)) {
    if (record.type === 'session_meta') return nonEmptyString(asObject(record.payload).id);
    if (line >= 20) break;
  }
  return null;
}

// `warn` receives problems that should not stop the import, such as a Codex
// SQLite schema this version does not understand.
export function discoverSessions(home = codexHome(), warn: (message: string) => void = () => {}): SessionSource[] {
  const sessions = new Map<string, SessionSource>();
  for (const dir of ['sessions', 'archived_sessions']) {
    for (const file of rolloutFiles(path.join(home, dir))) {
      const sessionId = rolloutSessionId(file);
      if (!sessionId) continue;
      const previous = sessions.get(sessionId) as RolloutSource | undefined;
      // A copy may exist in both locations. Import the latest one only.
      if (!previous || fs.statSync(file).mtimeMs > fs.statSync(previous.path).mtimeMs) {
        sessions.set(sessionId, { kind: 'rollout', sessionId, path: file, checkpointKey: file });
      }
    }
  }
  let history: HistorySource[] = [];
  // Codex's databases are an internal format that changes between versions;
  // keep the rollout sessions found above even if they cannot be read.
  try {
    history = discoverHistory(home, warn);
  } catch (error) {
    warn(`Codex history database skipped: ${(error as Error).message}`);
  }
  for (const src of history) {
    // Preserve complete rollouts where present, and fill in migrated histories.
    if (!sessions.has(src.sessionId)) sessions.set(src.sessionId, src);
  }
  return [...sessions.values()];
}
