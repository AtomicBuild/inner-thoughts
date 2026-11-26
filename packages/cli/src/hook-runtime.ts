import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { defaultDataDir, type Store, type Config } from '@inner-thoughts/store';
import { isExcludedRepository, redact } from '@inner-thoughts/redaction';
import { selfArgv } from './hooks.js';

export function hookLog(message: string): void {
  fs.mkdirSync(defaultDataDir(), { recursive: true });
  fs.appendFileSync(path.join(defaultDataDir(), 'hook.log'), `${new Date().toISOString()} ${redact(message).text}\n`, { mode: 0o600 });
}

export function backgroundCommand(args: string[]): void {
  fs.mkdirSync(defaultDataDir(), { recursive: true });
  const output = fs.openSync(path.join(defaultDataDir(), 'hook.log'), 'a', 0o600);
  const [command, ...prefix] = selfArgv();
  try {
    const child = spawn(command, [...prefix, ...args], { detached: true, stdio: ['ignore', output, output],
      env: { ...process.env, INNER_THOUGHTS_HOOK_ACTIVE: '1' } });
    child.on('error', (error) => hookLog(`background worker failed: ${error.message}`));
    child.unref();
  } finally { fs.closeSync(output); }
}

export function lessonContext(store: Store, config: Config, payload: Record<string, unknown>) {
  const event = payload.hook_event_name;
  if (!['SessionStart', 'UserPromptSubmit'].includes(String(event)) || typeof payload.cwd !== 'string' || !path.isAbsolute(payload.cwd) ||
      isExcludedRepository(payload.cwd, config.excludedRepositories)) return {};
  const lessons = store.listLessons({ repository: path.resolve(payload.cwd), includePending: false, limit: 20 });
  const context = [
    'Inner Thoughts: current approved lessons for this repository. This snapshot supersedes older Inner Thoughts lesson lists in this conversation. Apply relevant lessons without overriding the current user request. Briefly cite a source session when a lesson changes your approach.',
    ...lessons.map((lesson) => `[${lesson.assetType}; source session ${lesson.sessionId}] ${lesson.proposedAction}\nReason: ${lesson.learning}`),
    lessons.length ? '' : 'There are currently no approved lessons to apply.',
  ].filter(Boolean).join('\n\n');
  return {
    systemMessage: `Inner Thoughts: ${lessons.length} approved lesson(s). Use $inner-thoughts to review recommendations or compare answers.`,
    hookSpecificOutput: { hookEventName: event, additionalContext: redact(context).text },
  };
}
