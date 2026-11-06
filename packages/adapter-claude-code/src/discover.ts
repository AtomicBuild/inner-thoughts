import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface SessionSource {
  sessionId: string;
  projectDir: string; // ~/.claude/projects/<encoded-cwd>
  mainPath: string; // <projectDir>/<sessionId>.jsonl
  subagentPaths: string[]; // <projectDir>/<sessionId>/subagents/agent-*.jsonl
  customTitlePath: string | null;
}

export function claudeProjectsDir(): string {
  return process.env.CLAUDE_CONFIG_DIR
    ? path.join(process.env.CLAUDE_CONFIG_DIR, 'projects')
    : path.join(os.homedir(), '.claude', 'projects');
}

// Project folders created by `claude -p` runs in a tmpdir hold analysis
// sessions, not developer work.
function isTransientProject(name: string): boolean {
  return name.includes('var-folders') || name === '-tmp' || name.startsWith('-private-tmp');
}

export function discoverSessions(baseDir = claudeProjectsDir()): SessionSource[] {
  if (!fs.existsSync(baseDir)) return [];
  const out: SessionSource[] = [];
  for (const projectName of fs.readdirSync(baseDir)) {
    if (projectName.startsWith('.') || isTransientProject(projectName)) continue;
    const projectDir = path.join(baseDir, projectName);
    let entries: string[];
    try {
      if (!fs.statSync(projectDir).isDirectory()) continue;
      entries = fs.readdirSync(projectDir);
    } catch {
      continue;
    }
    for (const file of entries) {
      if (!file.endsWith('.jsonl')) continue;
      const sessionId = file.slice(0, -'.jsonl'.length);
      const sessionDir = path.join(projectDir, sessionId);
      const subagentsDir = path.join(sessionDir, 'subagents');
      const subagentPaths = fs.existsSync(subagentsDir)
        ? fs
            .readdirSync(subagentsDir)
            .filter((f) => f.startsWith('agent-') && f.endsWith('.jsonl'))
            .map((f) => path.join(subagentsDir, f))
            .sort()
        : [];
      const customTitlePath = path.join(sessionDir, 'custom-title.json');
      out.push({
        sessionId,
        projectDir,
        mainPath: path.join(projectDir, file),
        subagentPaths,
        customTitlePath: fs.existsSync(customTitlePath) ? customTitlePath : null,
      });
    }
  }
  return out;
}
