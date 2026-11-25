import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface CursorSessionSource {
  sessionId: string;
  projectName: string; // encoded cwd, e.g. Users-dev-app
  mainPath: string; // ~/.cursor/projects/<project>/agent-transcripts/<id>/<id>.jsonl
  subagentPaths: string[]; // <id>/subagents/*.jsonl
}

export function cursorProjectsDir(): string {
  return process.env.CURSOR_CONFIG_DIR
    ? path.join(process.env.CURSOR_CONFIG_DIR, 'projects')
    : path.join(os.homedir(), '.cursor', 'projects');
}

// Project folders created by `cursor-agent` runs in a tmpdir hold analysis
// sessions, not developer work. Bare-number folders are Cursor's own scratch.
function isTransientProject(name: string): boolean {
  return name.includes('var-folders') || name === 'tmp' || name.startsWith('private-tmp') || /^\d+$/.test(name);
}

// Cursor encodes the workspace path by replacing "/" with "-", which is lossy
// ("my-app" and "my/app" look the same). Walk the filesystem to find the
// directory that actually exists; fall back to the naive decoding.
export function decodeProjectPath(name: string): string {
  const parts = name.split('-');
  let current = '/';
  let i = 0;
  while (i < parts.length) {
    let matched = false;
    for (let j = parts.length; j > i; j--) {
      const candidate = path.join(current, parts.slice(i, j).join('-'));
      try {
        if (fs.statSync(candidate).isDirectory()) {
          current = candidate;
          i = j;
          matched = true;
          break;
        }
      } catch {
        // not a directory: try a shorter segment
      }
    }
    if (!matched) return '/' + parts.join('/');
  }
  return current;
}

export function discoverCursorSessions(baseDir = cursorProjectsDir()): CursorSessionSource[] {
  if (!fs.existsSync(baseDir)) return [];
  const out: CursorSessionSource[] = [];
  for (const projectName of fs.readdirSync(baseDir)) {
    if (projectName.startsWith('.') || isTransientProject(projectName)) continue;
    const transcripts = path.join(baseDir, projectName, 'agent-transcripts');
    let ids: string[];
    try {
      ids = fs.readdirSync(transcripts);
    } catch {
      continue;
    }
    for (const sessionId of ids) {
      const sessionDir = path.join(transcripts, sessionId);
      const mainPath = path.join(sessionDir, `${sessionId}.jsonl`);
      if (!fs.existsSync(mainPath)) continue;
      const subagentsDir = path.join(sessionDir, 'subagents');
      const subagentPaths = fs.existsSync(subagentsDir)
        ? fs
            .readdirSync(subagentsDir)
            .filter((f) => f.endsWith('.jsonl'))
            .map((f) => path.join(subagentsDir, f))
            .sort()
        : [];
      out.push({ sessionId, projectName, mainPath, subagentPaths });
    }
  }
  return out;
}
