// Claude Code hook installation. We only ever add our own entry to
// ~/.claude/settings.json and show the exact JSON before writing it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';

// Appended to the hook command so our entry can be recognised whatever path
// and quoting the command has. Declared as an option of `session-end`.
export const HOOK_FLAG = '--inner-thoughts-hook';
// Entries written before HOOK_FLAG existed: `"<node>" "<…inner-thoughts…>" session-end`.
const LEGACY_HOOK = /inner-thoughts[^\s]*["']?\s+session-end\s*$/;

export function isOurHookCommand(command: unknown): boolean {
  return typeof command === 'string' && (command.includes(HOOK_FLAG) || LEGACY_HOOK.test(command));
}

export function claudeSettingsPath(): string {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude');
  return path.join(dir, 'settings.json');
}

// Command that re-enters this CLI regardless of how it was launched
// (global install, npx cache, or `tsx` in the repo).
// The Node that ran `init` is preferred, but a version manager can remove it
// later (`nvm uninstall`, a Homebrew upgrade): the hook then falls back to the
// `node` on PATH instead of failing on every session end. POSIX shells only;
// Windows keeps the plain form.
export function selfCommand(entry = process.argv[1], node = process.execPath, platform = process.platform): string {
  if (entry.endsWith('.ts')) return `npx tsx "${entry}"`;
  if (platform === 'win32') return `"${node}" "${entry}"`;
  return `n="${node}"; [ -x "$n" ] || n=node; "$n" "${entry}"`;
}

// The CLI file a hook command runs (the last quoted path before `session-end`), when it can be read.
export function hookEntryPath(command: string): string | null {
  const m = /"([^"]+)"\s+session-end\b/.exec(command);
  return m ? m[1] : null;
}

// Installed hook commands whose CLI file no longer exists (the package was removed or moved).
export function brokenHookEntries(settings?: Settings): string[] {
  let s: Settings;
  try {
    s = settings ?? readSettings();
  } catch {
    return [];
  }
  return (s.hooks?.SessionEnd ?? [])
    .flatMap((g) => g.hooks ?? [])
    .filter((h) => isOurHookCommand(h.command))
    .map((h) => hookEntryPath(h.command as string))
    .filter((p): p is string => p !== null && !fs.existsSync(p));
}

export function hookEntry(): { matcher: string; hooks: Array<{ type: 'command'; command: string; timeout: number }> } {
  return { matcher: '', hooks: [{ type: 'command', command: `${selfCommand()} session-end ${HOOK_FLAG}`, timeout: 30 }] };
}

interface HookGroup {
  matcher?: string;
  hooks?: Array<{ type?: string; command?: string }>;
}

interface Settings {
  hooks?: Record<string, HookGroup[]>;
  [k: string]: unknown;
}

export class SettingsError extends Error {}

// A missing file is an empty configuration. Anything else (invalid JSON, a
// comment, no permission) stops the caller: rewriting the file from `{}`
// would erase the developer's settings.
export function readSettings(): Settings {
  const p = claudeSettingsPath();
  let text: string;
  try {
    text = fs.readFileSync(p, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new SettingsError(`cannot read ${p}: ${(e as Error).message}`);
  }
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new SettingsError(`${p} is not valid JSON (${(e as Error).message}); fix it or add the hook by hand, nothing was changed`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SettingsError(`${p} does not hold a JSON object; nothing was changed`);
  return parsed as Settings;
}

const isOurs = (g: HookGroup) => (g.hooks ?? []).some((h) => isOurHookCommand(h.command));
const countOurs = (groups: HookGroup[]) => groups.reduce((n, g) => n + (g.hooks ?? []).filter((h) => isOurHookCommand(h.command)).length, 0);

// Drops our commands, and the groups left empty, keeping anything else a group holds.
function withoutOurs(groups: HookGroup[]): HookGroup[] {
  return groups
    .map((g) => (isOurs(g) ? { ...g, hooks: (g.hooks ?? []).filter((h) => !isOurHookCommand(h.command)) } : g))
    .filter((g) => !Array.isArray(g.hooks) || g.hooks.length > 0);
}

export function isHookInstalled(settings?: Settings): boolean {
  try {
    return ((settings ?? readSettings()).hooks?.SessionEnd ?? []).some(isOurs);
  } catch {
    return false;
  }
}

// Write next to the file and rename, so a crash never leaves it half written.
function writeSettings(p: string, settings: Settings): void {
  const tmp = `${p}.inner-thoughts-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

export function backupPath(): string {
  return `${claudeSettingsPath()}.bak-inner-thoughts`;
}

export function installHook(): { path: string; backup: string | null; settings: Settings } {
  const settings = readSettings();
  settings.hooks ??= {};
  settings.hooks.SessionEnd = withoutOurs(settings.hooks.SessionEnd ?? []);
  settings.hooks.SessionEnd.push(hookEntry());
  const p = claudeSettingsPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // Keep the first backup: it is the file as it was before Inner Thoughts touched it.
  let backup: string | null = null;
  if (fs.existsSync(p)) {
    backup = backupPath();
    if (!fs.existsSync(backup)) fs.copyFileSync(p, backup);
  }
  writeSettings(p, settings);
  return { path: p, backup, settings };
}

// Returns how many entries were removed.
export function uninstallHook(): number {
  const settings = readSettings();
  const before = settings.hooks?.SessionEnd;
  if (!before) return 0;
  const removed = countOurs(before);
  if (removed === 0) return 0;
  const after = withoutOurs(before);
  if (after.length === 0) delete settings.hooks!.SessionEnd;
  else settings.hooks!.SessionEnd = after;
  if (Object.keys(settings.hooks!).length === 0) delete settings.hooks;
  writeSettings(claudeSettingsPath(), settings);
  return removed;
}

// Argv form for background workers and Codex notify; never invoke a shell.
export function selfArgv(argv = process.argv): string[] {
  const entry = path.resolve(argv[1]);
  return entry.endsWith('.ts')
    ? [argv[0], '--import', createRequire(import.meta.url).resolve('tsx'), entry]
    : [argv[0], entry];
}
