// Is the provider behind an agent usable right now? Runs the agent CLI's own
// status command (no model call, no cost) so the UI can warn before an
// analysis fails. Best effort: anything unexpected is 'unknown' and never
// blocks an analysis.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type ProviderState = 'ready' | 'not-installed' | 'not-logged-in' | 'unknown';

export interface ProviderReadiness {
  state: ProviderState;
  message: string; // for the developer; empty when ready
  fix: string | null; // command that fixes it
}

interface ProviderSpec {
  name: string;
  bin: string;
  statusArgs: string[];
  install: string;
  login: string;
  // true = logged in, false = logged out, null = cannot tell
  parse: (out: string, code: number | null) => boolean | null;
}

// The Cursor installer puts `cursor-agent` (and an `agent` alias) in
// ~/.local/bin, which is often not on the PATH of a server started from an
// IDE or a launcher. Look there too before declaring it missing.
export function resolveBin(names: string[], extraDirs: string[] = []): string | null {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...extraDirs, path.join(os.homedir(), '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  for (const dir of dirs) {
    for (const n of names) {
      const f = path.join(dir, n);
      try {
        fs.accessSync(f, fs.constants.X_OK);
        if (fs.statSync(f).isFile()) return f;
      } catch {
        // not here
      }
    }
  }
  return null;
}

export function cursorAgentBin(): string {
  return process.env.CURSOR_AGENT_BIN ?? resolveBin(['cursor-agent']) ?? 'cursor-agent';
}

export function claudeBin(): string {
  return resolveBin(['claude']) ?? 'claude';
}

const SPECS: Record<string, ProviderSpec> = {
  'claude-code': {
    name: 'Claude Code',
    get bin() {
      return claudeBin();
    },
    statusArgs: ['auth', 'status'],
    install: 'npm install -g @anthropic-ai/claude-code',
    login: 'claude auth login',
    parse: (out) => {
      try {
        return Boolean((JSON.parse(out) as { loggedIn?: boolean }).loggedIn);
      } catch {
        return /not logged in/i.test(out) ? false : null;
      }
    },
  },
  cursor: {
    name: 'Cursor',
    get bin() {
      return cursorAgentBin();
    },
    statusArgs: ['status'],
    install: 'curl https://cursor.com/install -fsS | bash',
    login: 'cursor-agent login',
    parse: (out, code) => {
      if (/not (logged|signed) in|not authenticated|please (log|sign) ?in|login required/i.test(out)) return false;
      if (/logged in|signed in|authenticated/i.test(out)) return true;
      return code === 0 ? null : false;
    },
  },
};

function run(bin: string, args: string[], timeoutMs: number): Promise<{ out: string; code: number | null; missing: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (r: { code: number | null; missing: boolean }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ out, ...r });
    };
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: null, missing: false });
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', (e) => finish({ code: null, missing: (e as NodeJS.ErrnoException).code === 'ENOENT' }));
    child.on('close', (code) => finish({ code, missing: false }));
  });
}

export async function checkProvider(agent: string): Promise<ProviderReadiness> {
  const spec = SPECS[agent];
  if (!spec) return { state: 'unknown', message: '', fix: null };
  const r = await run(spec.bin, spec.statusArgs, 8000);
  if (r.missing) return { state: 'not-installed', message: `${spec.name} CLI is not installed (or not found), so sessions cannot be analyzed.`, fix: spec.install };
  const loggedIn = spec.parse(r.out, r.code);
  if (loggedIn === false) return { state: 'not-logged-in', message: `You are not logged in to ${spec.name}, so sessions cannot be analyzed.`, fix: spec.login };
  if (loggedIn === true) return { state: 'ready', message: '', fix: null };
  return { state: 'unknown', message: '', fix: null };
}

// Turn a failure from a provider CLI into something actionable.
export function explainProviderError(agent: string, raw: string): string | null {
  const spec = SPECS[agent];
  if (!spec) return null;
  if (/ENOENT|not found/i.test(raw) && raw.includes(path.basename(spec.bin))) return `${spec.name} CLI is not installed (or not found). Install it with: ${spec.install}`;
  if (/not (logged|signed) in|log ?in required|please (log|sign) ?in|authenticat|unauthori[sz]ed|invalid api key|\b401\b/i.test(raw)) {
    return `You are not logged in to ${spec.name}. Run: ${spec.login}`;
  }
  return null;
}
