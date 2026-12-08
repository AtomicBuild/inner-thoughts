import * as fs from 'node:fs';
import * as path from 'node:path';
import { codexHome } from '@inner-thoughts/adapter-codex';
import { selfCommand } from './hooks.js';

type Handler = { type: string; command?: string; [key: string]: unknown };
type Group = { hooks: Handler[]; [key: string]: unknown };
interface HookFile { hooks?: Record<string, Group[]>; [key: string]: unknown }
const owns = (handler: Handler) => handler.type === 'command' && /(?:^|\s)codex-hook\s*$/.test(handler.command ?? '');

export const codexHooksPath = () => path.join(codexHome(), 'hooks.json');

export function codexHookEntries(): Record<string, Group[]> {
  const command = `${selfCommand()} codex-hook`;
  const lessons = { type: 'command', command, timeout: 10, statusMessage: 'Loading Inner Thoughts lessons', additionalContextLimit: 5000 };
  return {
    SessionStart: [{ matcher: 'startup|resume|clear|compact|fork', hooks: [lessons] }],
    UserPromptSubmit: [{ hooks: [lessons] }],
    Stop: [{ hooks: [{ type: 'command', command, timeout: 3 }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command, timeout: 3 }] }],
  };
}

function read(file: string): HookFile {
  if (!fs.existsSync(file)) return {};
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as HookFile;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (value.hooks !== undefined && (!value.hooks || typeof value.hooks !== 'object' || Array.isArray(value.hooks))) ||
      Object.values(value.hooks ?? {}).some((groups) => !Array.isArray(groups) || groups.some((group) => !group || !Array.isArray(group.hooks) || group.hooks.some((h) => !h || typeof h !== 'object')))) {
    throw new Error(`Invalid hook configuration: ${file}. Existing content was not changed.`);
  }
  return value;
}

function removeOwn(config: HookFile): HookFile {
  for (const [event, groups] of Object.entries(config.hooks ?? {})) {
    config.hooks![event] = groups.map((group) => ({ ...group, hooks: group.hooks.filter((h) => !owns(h)) })).filter((group) => group.hooks.length);
    if (!config.hooks![event].length) delete config.hooks![event];
  }
  return config;
}

export function codexHooksInstalled(file = codexHooksPath()): boolean {
  const config = read(file);
  return Object.keys(codexHookEntries()).every((event) => config.hooks?.[event]?.some((group) => group.hooks.some(owns)));
}

export function installCodexHooks(file = codexHooksPath()): string {
  const config = removeOwn(read(file));
  config.hooks ??= {};
  for (const [event, groups] of Object.entries(codexHookEntries())) config.hooks[event] = [...(config.hooks[event] ?? []), ...groups];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && !fs.existsSync(`${file}.bak-inner-thoughts`)) fs.copyFileSync(file, `${file}.bak-inner-thoughts`);
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  return file;
}

export function uninstallCodexHooks(file = codexHooksPath()): void {
  if (!fs.existsSync(file)) return;
  const config = removeOwn(read(file));
  if (!fs.existsSync(`${file}.bak-inner-thoughts`)) fs.copyFileSync(file, `${file}.bak-inner-thoughts`);
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
}

// Inspect generated hook commands without executing user configuration.
export function brokenCodexHookEntries(file = codexHooksPath()): string[] {
  const commands = Object.values(read(file).hooks ?? {}).flatMap((groups) => groups.flatMap((g) => g.hooks)).filter(owns);
  return [...new Set(commands.flatMap((h) => {
    const match = /"([^"\n]+)"\s+codex-hook\s*$/.exec(h.command ?? '');
    return match && path.isAbsolute(match[1]) && !fs.existsSync(match[1]) ? [match[1]] : [];
  }))];
}
