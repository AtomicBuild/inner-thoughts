// Claude Code hook installation. We only ever add our own entry to
// ~/.claude/settings.json and show the exact JSON before writing it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const HOOK_MARKER = 'inner-thoughts session-end';

export function claudeSettingsPath(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  return path.join(dir, 'settings.json');
}

// Command that re-enters this CLI regardless of how it was launched
// (global install, npx cache, or `tsx` in the repo).
export function selfCommand(): string {
  const entry = process.argv[1];
  if (entry.endsWith('.ts')) return `npx tsx "${entry}"`;
  return `"${process.execPath}" "${entry}"`;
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
  return (settings.hooks?.SessionEnd ?? []).some((e) => e.hooks.some((h) => h.command.includes(HOOK_MARKER)));
}

export function installHook(): { path: string; settings: Settings } {
  const settings = readSettings();
  settings.hooks ??= {};
  settings.hooks.SessionEnd = (settings.hooks.SessionEnd ?? []).filter((e) => !e.hooks.some((h) => h.command.includes(HOOK_MARKER)));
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
  settings.hooks.SessionEnd = settings.hooks.SessionEnd.filter((e) => !e.hooks.some((h) => h.command.includes(HOOK_MARKER)));
  if (settings.hooks.SessionEnd.length === 0) delete settings.hooks.SessionEnd;
  fs.writeFileSync(claudeSettingsPath(), JSON.stringify(settings, null, 2) + '\n');
}

// Cursor hooks live in ~/.cursor/hooks.json. `stop` fires when the agent
// finishes a turn, so the hook only imports the conversation; analysis is
// queued by `open`/`init` once the session has settled.
export const CURSOR_HOOK_MARKER = 'session-end --agent cursor';

export function cursorHooksPath(): string {
  return path.join(process.env.CURSOR_CONFIG_DIR ?? path.join(os.homedir(), '.cursor'), 'hooks.json');
}

export function cursorHookEntry(): { command: string } {
  return { command: `${selfCommand()} session-end --agent cursor` };
}

interface CursorHooks {
  version?: number;
  hooks?: Record<string, Array<{ command: string }>>;
  [k: string]: unknown;
}

function readCursorHooks(): CursorHooks {
  try {
    return JSON.parse(fs.readFileSync(cursorHooksPath(), 'utf8')) as CursorHooks;
  } catch {
    return {};
  }
}

const isOurs = (e: { command: string }) => e.command.includes(CURSOR_HOOK_MARKER);

export function isCursorHookInstalled(h = readCursorHooks()): boolean {
  return (h.hooks?.stop ?? []).some(isOurs);
}

export function installCursorHook(): { path: string } {
  const h = readCursorHooks();
  h.version ??= 1;
  h.hooks ??= {};
  h.hooks.stop = [...(h.hooks.stop ?? []).filter((e) => !isOurs(e)), cursorHookEntry()];
  const p = cursorHooksPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.bak-inner-thoughts`);
  fs.writeFileSync(p, JSON.stringify(h, null, 2) + '\n');
  return { path: p };
}

export function uninstallCursorHook(): void {
  const h = readCursorHooks();
  if (!h.hooks?.stop) return;
  h.hooks.stop = h.hooks.stop.filter((e) => !isOurs(e));
  if (h.hooks.stop.length === 0) delete h.hooks.stop;
  fs.writeFileSync(cursorHooksPath(), JSON.stringify(h, null, 2) + '\n');
}
