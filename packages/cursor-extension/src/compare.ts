// /inner-compare for Cursor: answers one prompt twice with the same model and
// the same base instructions, once plain and once with the lessons, through
// `cursor-agent -p` (the developer's own Cursor login and model). Two
// tool-less completions, so a few cents per comparison.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { lessonsText } from '@inner-thoughts/core';
import { redact } from '@inner-thoughts/redaction';
import { exec } from './cli.js';
import type { Lesson } from './data.js';

export interface Answer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
}

export interface Compare {
  prompt: string;
  lessonIds: string[];
  status: 'running' | 'done' | 'failed';
  error: string | null;
  baseline: Answer | null;
  withLessons: Answer | null;
  vote: 'baseline' | 'lessons' | 'same' | null;
  startedAt: string;
}

// Same base for both answers, so the lessons are the only difference.
export const COMPARE_SYSTEM =
  'You are a senior software engineer helping a developer in their repository. ' +
  'Answer in plain text (no markdown headings or tables; short paragraphs or simple dashes are fine). ' +
  'Be concrete and practical. Keep it under 250 words.';

// Cursor's CLI has no system-prompt flag, so instructions travel in the prompt.
export function buildPrompts(prompt: string, lessons: Lesson[]): { baseline: string; withLessons: string } {
  const user = redact(prompt).text;
  const wrap = (system: string) => `${system}\n\nDo not use tools or read files. Answer directly.\n\n--- REQUEST ---\n${user}`;
  return { baseline: wrap(COMPARE_SYSTEM), withLessons: wrap(`${COMPARE_SYSTEM}\n\n${lessonsText(lessons)}`) };
}

export function cursorAgentCommand(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  if (env.CURSOR_AGENT_BIN) return env.CURSOR_AGENT_BIN;
  const dirs = [...(env.PATH ?? '').split(path.delimiter), path.join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  for (const dir of dirs) {
    const f = path.join(dir, 'cursor-agent');
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return f;
    } catch {
      // not here
    }
  }
  return 'cursor-agent';
}

type Exec = typeof exec;

export async function askCursor(prompt: string, run: Exec = exec, bin = cursorAgentCommand()): Promise<Answer> {
  // An empty directory under tmp: nothing to read or change. `ask` mode is
  // read-only and --trust is required because print mode refuses untrusted workspaces.
  const cwd = path.join(os.tmpdir(), 'inner-thoughts-cursor');
  fs.mkdirSync(cwd, { recursive: true });
  const t0 = Date.now();
  const { stdout } = await run(bin, ['-p', '--output-format', 'json', '--mode', 'ask', '--trust', prompt], { cwd, timeoutMs: 180_000 });
  const res = JSON.parse(stdout.split('\n').find((l) => l.trim().startsWith('{')) ?? stdout) as {
    is_error?: boolean;
    result?: string;
    usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number };
  };
  if (res.is_error) throw new Error(`Cursor answered with an error: ${(res.result ?? '').slice(0, 300)}. Check \`cursor-agent login\`.`);
  const u = res.usage;
  return {
    text: (res.result ?? '').trim(),
    inputTokens: (u?.inputTokens ?? 0) + (u?.cacheReadTokens ?? 0) + (u?.cacheWriteTokens ?? 0),
    outputTokens: u?.outputTokens ?? 0,
    seconds: Math.round((Date.now() - t0) / 1000),
  };
}

export async function runCompare(prompt: string, lessons: Lesson[], run: Exec = exec, bin = cursorAgentCommand()): Promise<Compare> {
  const base: Compare = { prompt, lessonIds: lessons.map((l) => l.id), status: 'running', error: null, baseline: null, withLessons: null, vote: null, startedAt: new Date().toISOString() };
  const prompts = buildPrompts(prompt, lessons);
  const [a, b] = await Promise.allSettled([askCursor(prompts.baseline, run, bin), askCursor(prompts.withLessons, run, bin)]);
  const failed = [a, b].find((r): r is PromiseRejectedResult => r.status === 'rejected');
  return {
    ...base,
    status: failed ? 'failed' : 'done',
    error: failed ? (failed.reason as Error).message : null,
    baseline: a.status === 'fulfilled' ? a.value : null,
    withLessons: b.status === 'fulfilled' ? b.value : null,
  };
}
