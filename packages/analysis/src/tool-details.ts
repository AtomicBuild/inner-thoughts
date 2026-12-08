import type { Event } from '@inner-thoughts/core';

// Interpret provider inputs once, for both metrics and the model's evidence.
export function toolDetails(event: Event): { name: string; command: string | null; files: string[]; input: Record<string, unknown>; raw: string } {
  const name = (event.toolName ?? '').replace(/^(?:functions|tools)\./, '');
  const raw = event.toolInput ?? '';
  let input: Record<string, unknown> = {};
  let patch = raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
    if (typeof parsed === 'string') patch = parsed;
  } catch { /* custom tools can take raw text */ }
  const shell = ['Bash', 'exec_command', 'shell', 'shell_command'].includes(name);
  const cmd = input.command ?? input.cmd;
  const command = shell ? (typeof cmd === 'string' ? cmd : Array.isArray(cmd) ? cmd.join(' ') : null) : null;
  const files = new Set<string>();
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'StrReplace', 'apply_patch'].includes(name)) {
    const file = input.file_path ?? input.path ?? input.notebook_path;
    if (typeof file === 'string') files.add(file);
    if (name === 'apply_patch') {
      patch = typeof input.patch === 'string' ? input.patch : typeof input.input === 'string' ? input.input : patch;
      for (const match of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) files.add(match[1].trim());
      if (Array.isArray(input.changes)) {
        for (const change of input.changes) {
          if (change && typeof change === 'object' && typeof change.path === 'string') files.add(change.path);
          if (change && typeof change === 'object' && typeof change.kind?.move_path === 'string') files.add(change.kind.move_path);
        }
      }
    }
  }
  return { name, command, files: [...files], input, raw };
}

export function mainEvents(events: Event[]): Event[] {
  // Orphaned subagent transcripts still need a usable standalone journal.
  return events.some((e) => !e.isSidechain) ? events.filter((e) => !e.isSidechain) : events;
}
