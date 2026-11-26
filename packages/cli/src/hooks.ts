// Claude Code hook installation. We only ever add our own entry to
// ~/.claude/settings.json and show the exact JSON before writing it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';

export const HOOK_MARKER = 'inner-thoughts session-end';

export function claudeSettingsPath(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  return path.join(dir, 'settings.json');
}

// Command that re-enters this CLI regardless of how it was launched
// (global install, npx cache, or `tsx` in the repo).
export function selfCommand(): string {
  return selfArgv().map(shellQuote).join(' ');
}

export function selfArgv(argv = process.argv): string[] {
  const entry = path.resolve(argv[1]);
  return entry.endsWith('.ts')
    ? [argv[0], '--import', createRequire(import.meta.url).resolve('tsx'), entry]
    : [argv[0], entry];
}

export function shellQuote(value: string): string {
  if (process.platform === 'win32') return `"${value.replace(/"/g, '\\"')}"`;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function hookEntry(): { matcher: string; hooks: Array<{ type: 'command'; command: string; timeout: number }> } {
  return { matcher: '', hooks: [{ type: 'command', command: `${selfCommand()} session-end`, timeout: 30 }] };
}

interface Settings {
  hooks?: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string }> }>>;
  [k: string]: unknown;
}

export function readSettings(): Settings {
  try {
    return JSON.parse(fs.readFileSync(claudeSettingsPath(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

export function isHookInstalled(settings = readSettings()): boolean {
  return (settings.hooks?.SessionEnd ?? []).some((e) => e.hooks.some((h) => ownsClaudeHook(h.command)));
}

function ownsClaudeHook(command: string): boolean {
  return command === `${selfCommand()} session-end` || command.includes(HOOK_MARKER) ||
    /(?:inner-thoughts(?:\.js)?|packages[/\\]cli[/\\]src[/\\]index\.ts)['"]?\s+session-end$/.test(command);
}

function removeClaudeHook(settings: Settings): void {
  if (!settings.hooks?.SessionEnd) return;
  settings.hooks.SessionEnd = settings.hooks.SessionEnd.map((entry) => ({ ...entry,
    hooks: entry.hooks.filter((hook) => !ownsClaudeHook(hook.command)),
  })).filter((entry) => entry.hooks.length);
}

export function installHook(): { path: string; settings: Settings } {
  const settings = readSettings();
  settings.hooks ??= {};
  removeClaudeHook(settings);
  settings.hooks.SessionEnd ??= [];
  settings.hooks.SessionEnd.push(hookEntry());
  const p = claudeSettingsPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.bak-inner-thoughts`);
  fs.writeFileSync(p, JSON.stringify(settings, null, 2) + '\n');
  return { path: p, settings };
}

export function uninstallHook(): void {
  const settings = readSettings();
  if (!settings.hooks?.SessionEnd) return;
  removeClaudeHook(settings);
  if (settings.hooks.SessionEnd.length === 0) delete settings.hooks.SessionEnd;
  fs.writeFileSync(claudeSettingsPath(), JSON.stringify(settings, null, 2) + '\n');
}
