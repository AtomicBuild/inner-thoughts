// Runs the Inner Thoughts CLI as a subprocess, the same way the Claude Code
// mod does: the extension owns no business logic, the CLI does.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface CliSpec {
  command: string;
  args: string[];
}

// Where the CLI is, in order: the configured command; the entry that
// `inner-thoughts hook install --agent cursor` registered in
// ~/.cursor/mcp.json (minus its trailing `mcp`); `inner-thoughts` on PATH.
export function resolveCli(setting: string, cursorDir = path.join(os.homedir(), '.cursor')): CliSpec {
  const configured = setting.trim();
  if (configured) {
    const [command, ...args] = configured.split(/\s+/);
    return { command, args };
  }
  try {
    const mcp = JSON.parse(fs.readFileSync(path.join(cursorDir, 'mcp.json'), 'utf8')) as {
      mcpServers?: Record<string, { command?: string; args?: string[] }>;
    };
    const entry = mcp.mcpServers?.['inner-thoughts'];
    if (entry?.command) {
      const args = [...(entry.args ?? [])];
      if (args[args.length - 1] === 'mcp') args.pop();
      return { command: entry.command, args };
    }
  } catch {
    // not installed: fall through
  }
  return { command: 'inner-thoughts', args: [] };
}

// An editor launched from the Dock inherits a short PATH; add the usual Node
// and tool locations so `npx`, `node` and `cursor-agent` are found.
export function toolPath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const extra = [path.join(home, '.local', 'bin'), path.join(home, '.volta', 'bin'), path.join(home, '.nvm', 'current', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  return [...extra, ...(env.PATH ?? '/usr/bin:/bin').split(path.delimiter)].join(path.delimiter);
}

export interface ExecOptions {
  cwd?: string;
  stdin?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export function exec(command: string, args: string[], opts: ExecOptions = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...opts.env, PATH: toolPath({ ...process.env, ...opts.env }) };
    const child = spawn(command, args, { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, opts.timeoutMs) : null;
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
    child.stdin.on('error', () => { /* close/error reports the failure */ });
    child.on('error', (e: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      reject(new Error(e.code === 'ENOENT' ? `${command} was not found. Run \`inner-thoughts hook install --agent cursor\` or set innerThoughts.command.` : e.message));
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) return reject(new Error(`${command} timed out after ${Math.round((opts.timeoutMs ?? 0) / 1000)}s`));
      if (code !== 0) return reject(new Error(stderr.trim().split('\n').pop() || `${command} exited ${code}`));
      resolve({ stdout, stderr });
    });
    child.stdin.end(opts.stdin ?? '');
  });
}

// The first line that parses as a JSON object: CLIs may print notices first.
export function parseJsonLine<T>(stdout: string): T {
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (t.startsWith('{')) {
      try {
        return JSON.parse(t) as T;
      } catch {
        // keep looking
      }
    }
  }
  try {
    return JSON.parse(stdout) as T;
  } catch {
    throw new Error('the Inner Thoughts CLI returned unreadable output');
  }
}
