import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { openStore, DEFAULT_CONFIG, saveConfig } from '@inner-thoughts/store';
import { Session, JournalEntry, Recommendation } from '@inner-thoughts/core';
import { brokenCodexHookEntries, codexHookEntries, installCodexHooks, uninstallCodexHooks, codexHooksInstalled } from './codex-hooks.js';
import { lessonContext } from './hook-runtime.js';
import { captureCodexTurn } from './codex.js';
import { installHook, uninstallHook, isHookInstalled, claudeSettingsPath } from './hooks.js';

const dirs: string[] = [];
const temporary = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inner-hooks-')); dirs.push(dir); return dir; };
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

it('installs, updates and removes only its own hook handlers, preserving user configuration', () => {
  const file = path.join(temporary(), 'hooks.json');
  const other = { type: 'command', command: 'echo existing', timeout: 2 };
  const original = { description: 'User hooks', hooks: { Stop: [{ matcher: 'custom', hooks: [other] }] } };
  fs.writeFileSync(file, JSON.stringify(original));
  installCodexHooks(file);
  expect(JSON.parse(fs.readFileSync(file + '.bak-inner-thoughts', 'utf8'))).toEqual(original);
  expect(codexHooksInstalled(file)).toBe(true);
  const installed = fs.readFileSync(file, 'utf8');
  installCodexHooks(file);
  expect(fs.readFileSync(file, 'utf8')).toBe(installed);
  expect(codexHookEntries().SessionEnd[0].hooks[0].timeout).toBe(3);
  uninstallCodexHooks(file);
  expect(codexHooksInstalled(file)).toBe(false);
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(original);
});

it('does not overwrite malformed hook configuration', () => {
  const file = path.join(temporary(), 'hooks.json');
  fs.writeFileSync(file, '{unfinished');
  expect(() => installCodexHooks(file)).toThrow();
  expect(fs.readFileSync(file, 'utf8')).toBe('{unfinished');
});

it('keeps Claude hook management idempotent with the shared source launcher', () => {
  const dir = temporary(); vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
  installHook(); installHook();
  expect(isHookInstalled()).toBe(true);
  const settings = JSON.parse(fs.readFileSync(claudeSettingsPath(), 'utf8'));
  expect(settings.hooks.SessionEnd).toHaveLength(1);
  settings.hooks.SessionEnd[0].hooks.push({ type: 'command', command: 'echo user-hook' });
  fs.writeFileSync(claudeSettingsPath(), JSON.stringify(settings));
  uninstallHook();
  expect(JSON.parse(fs.readFileSync(claudeSettingsPath(), 'utf8')).hooks.SessionEnd[0].hooks).toEqual([{ type: 'command', command: 'echo user-hook' }]);
});

const cliArgs = () => ['--import', createRequire(import.meta.url).resolve('tsx'), fileURLToPath(new URL('./index.ts', import.meta.url))];

it('init can install only Codex hooks without changing Claude settings or enabling consent', () => {
  const dir = temporary(); const home = path.join(dir, 'codex');
  const env = { ...process.env, INNER_THOUGHTS_HOME: path.join(dir, 'store'), CODEX_HOME: home, CLAUDE_CONFIG_DIR: path.join(dir, 'claude') };
  execFileSync(process.execPath, [...cliArgs(), 'init', '--agent', 'codex', '--yes'], { cwd: dir, env, timeout: 10000 });
  expect(codexHooksInstalled(path.join(home, 'hooks.json'))).toBe(true);
  expect(fs.existsSync(path.join(dir, 'claude', 'settings.json'))).toBe(false);
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'store', 'config.json'), 'utf8')).consent.externalAnalysis).toBe(false);
});

function seedLesson(store: ReturnType<typeof openStore>, repository: string) {
  store.upsertSession(Session.parse({ id: 'source', developer: 'dev', agent: 'codex', repository,
    startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), sourcePath: '/fixture' }), []);
  store.saveAnalysis('source', {
    journal: JournalEntry.parse({ id: 'journal', sessionId: 'source', task: 'Fix a boundary', successes: [], friction: [], improvements: [], learning: 'Check boundary inputs.' }),
    recommendations: [Recommendation.parse({ id: 'lesson', journalEntryId: 'journal', proposedAction: 'Test boundary inputs.', assetType: 'project_rule', approval: 'approved' }),
      Recommendation.parse({ id: 'pending', journalEntryId: 'journal', proposedAction: 'Unreviewed rule.', assetType: 'project_rule' })],
    observations: [], runs: [],
  });
}

it('injects only current approved lessons with provenance, reloads verdicts and respects exclusions', () => {
  const dir = temporary();
  const store = openStore(path.join(dir, 'store'));
  try {
    seedLesson(store, dir);
    const payload = { hook_event_name: 'UserPromptSubmit', cwd: dir };
    const initial = lessonContext(store, DEFAULT_CONFIG, payload);
    expect(initial.hookSpecificOutput?.additionalContext).toContain('Test boundary inputs.');
    expect(initial.hookSpecificOutput?.additionalContext).toContain('source session source');
    expect(JSON.stringify(initial)).not.toContain('Unreviewed rule.');
    store.updateRecommendation('lesson', { approval: 'rejected' });
    expect(lessonContext(store, DEFAULT_CONFIG, payload).hookSpecificOutput?.additionalContext).toContain('no approved lessons');
    expect(lessonContext(store, { ...DEFAULT_CONFIG, excludedRepositories: [dir] }, payload)).toEqual({});
    expect(lessonContext(store, DEFAULT_CONFIG, { ...payload, cwd: 'relative' })).toEqual({});
  } finally { store.close(); }
});

function rollout(home: string) {
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true });
  const timestamp = new Date().toISOString();
  const record = (type: string, payload: unknown) => JSON.stringify({ type, timestamp, payload });
  const file = path.join(home, 'sessions', 's.jsonl');
  fs.writeFileSync(file, [record('session_meta', { id: 's', cwd: '/work/app' }),
    record('response_item', { type: 'message', role: 'user', content: 'Fix the boundary' }),
    record('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c1', input: '*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+fixed\n*** End Patch' }),
    record('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: 'Success' }),
  ].join('\n'));
  return file;
}

it('queues unchanged local captures after consent, deduplicates notifications and preserves analyzed journals', () => {
  const dir = temporary(); const home = path.join(dir, 'codex'); rollout(home);
  const store = openStore(path.join(dir, 'store'));
  const payload = JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 's' });
  const consent = { ...DEFAULT_CONFIG, consent: { externalAnalysis: true } };
  try {
    expect(captureCodexTurn(store, DEFAULT_CONFIG, payload, { codexHome: home })?.queued).toBe(0);
    expect(captureCodexTurn(store, consent, payload, { codexHome: home })).toMatchObject({ skipped: 1, queued: 1 });
    expect(captureCodexTurn(store, consent, payload, { codexHome: home })?.queued).toBe(0);
    const job = store.nextJob('analyze')!;
    expect(captureCodexTurn(store, consent, payload, { codexHome: home })?.queued).toBe(0);
    store.saveAnalysis('s', { journal: null, recommendations: [], observations: [], runs: [] });
    store.finishJob(job.id);
    expect(captureCodexTurn(store, consent, payload, { codexHome: home })?.queued).toBe(0);
  } finally { store.close(); }
});

it('does not import or analyze excluded repositories', () => {
  const dir = temporary(); const home = path.join(dir, 'codex'); rollout(home);
  const store = openStore(path.join(dir, 'store'));
  try {
    const result = captureCodexTurn(store, { ...DEFAULT_CONFIG, consent: { externalAnalysis: true }, excludedRepositories: ['/work'] },
      JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 's' }), { codexHome: home });
    expect(result).toMatchObject({ excluded: 1, queued: 0 });
    expect(store.listSessions()).toHaveLength(0);
  } finally { store.close(); }
});

it('claims jobs atomically and preserves a forced rerun without running one session concurrently', () => {
  const dir = temporary(); const a = openStore(dir); const b = openStore(dir);
  try {
    expect(a.enqueue('analyze', { sessionId: 's' })).toBe(true);
    expect(b.enqueue('analyze', { sessionId: 's' })).toBe(false);
    const first = a.nextJob('analyze')!;
    expect(b.nextJob('analyze')).toBeNull();
    expect(b.enqueue('analyze', { sessionId: 's', force: true })).toBe(true);
    expect(b.nextJob('analyze')).toBeNull();
    a.finishJob(first.id);
    expect(b.nextJob('analyze')?.payload).toMatchObject({ sessionId: 's', force: true });
  } finally { a.close(); b.close(); }
});

it.skipIf(process.platform === 'win32')('runs Stop and SessionEnd through background capture and analysis only once', async () => {
  const dir = temporary(); const home = path.join(dir, 'codex'); rollout(home);
  const data = path.join(dir, 'store');
  saveConfig({ ...DEFAULT_CONFIG, consent: { externalAnalysis: true } }, data);
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const calls = path.join(dir, 'calls');
  fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.HOOK_TEST_CALLS, process.env.INNER_THOUGHTS_HOOK_ACTIVE + '\\n');
process.stdin.resume();
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  const schema = JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8'));
  const answer = schema.properties.observations ? { observations: [] } : { task: 'Fixed boundary', successes: [], friction: [], improvements: [], learning: 'Test boundaries', suggested_action: null, recommendations: [] };
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(answer) } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 10 } }));
});
`, { mode: 0o755 });
  const command = ['--import', createRequire(import.meta.url).resolve('tsx'), fileURLToPath(new URL('./index.ts', import.meta.url)), 'codex-hook'];
  const env = { ...process.env, INNER_THOUGHTS_HOME: data, CODEX_HOME: home, HOOK_TEST_CALLS: calls,
    INNER_THOUGHTS_HOOK_ACTIVE: '', PATH: [bin, path.dirname(process.execPath)].join(path.delimiter) };
  const send = (event: string) => execFileSync(process.execPath, command, { cwd: dir, env,
    input: JSON.stringify({ hook_event_name: event, session_id: 's', cwd: '/work/app' }), timeout: 5000 });
  send('Stop');
  await expect.poll(() => {
    const store = openStore(data);
    try { return store.getSession('s')?.status; } finally { store.close(); }
  }, { timeout: 10000, interval: 100 }).toBe('captured');
  expect(fs.existsSync(calls)).toBe(false);
  send('SessionEnd');
  await expect.poll(() => {
    const store = openStore(data);
    try { return store.getJournal('s')?.entry.task; } finally { store.close(); }
  }, { timeout: 15000, interval: 100 }).toBe('Fixed boundary');
  await expect.poll(() => fs.readFileSync(path.join(data, 'hook.log'), 'utf8').match(/codex s: imported/g)?.length ?? 0,
    { timeout: 10000, interval: 100 }).toBe(2);
  expect(fs.readFileSync(calls, 'utf8').trim().split('\n')).toEqual(['1', '1']);
}, 20000);

it.skipIf(process.platform === 'win32')('CLI comparisons pass the configured Claude model to both answers', () => {
  const dir = temporary(); const data = path.join(dir, 'store');
  const store = openStore(data);
  try { seedLesson(store, dir); } finally { store.close(); }
  saveConfig({ ...DEFAULT_CONFIG, claudeModel: 'haiku', consent: { externalAnalysis: true } }, data);
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : 'unconfigured';
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ structured_output: { answer: model }, modelUsage: { [model]: {} } })));
`, { mode: 0o755 });
  const output = execFileSync(process.execPath, [...cliArgs(), 'compare', 'How should I test this?', '--repo', dir, '--agent', 'claude-code', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 10000, env: { ...process.env, INNER_THOUGHTS_HOME: data, PATH: [bin, path.dirname(process.execPath)].join(path.delimiter) } });
  expect(JSON.parse(output)).toMatchObject({ baseline: 'haiku', withLessons: 'haiku', models: { baseline: 'haiku', withLessons: 'haiku' } });
});


it('reports missing Codex CLI targets and keeps the original backup across updates', () => {
  const dir = temporary(); const file = path.join(dir, 'hooks.json');
  const missing = path.join(dir, 'removed', 'cli.js');
  fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `"node" "${missing}" codex-hook` }] }] } }));
  expect(brokenCodexHookEntries(file)).toEqual([missing]);
  const original = fs.readFileSync(file, 'utf8');
  installCodexHooks(file); installCodexHooks(file); uninstallCodexHooks(file);
  expect(fs.readFileSync(file + '.bak-inner-thoughts', 'utf8')).toBe(original);
});

it('includes pending lessons only when configured and reports pending counts without injecting their text by default', () => {
  const dir = temporary(); const store = openStore(path.join(dir, 'store'));
  try {
    seedLesson(store, dir);
    const payload = { hook_event_name: 'SessionStart', cwd: dir };
    expect(lessonContext(store, DEFAULT_CONFIG, payload).systemMessage).toContain('1 pending review');
    const enabled = lessonContext(store, { ...DEFAULT_CONFIG, codexIncludePending: true }, payload);
    expect(enabled.hookSpecificOutput?.additionalContext).toContain('[pending;');
    expect(enabled.hookSpecificOutput?.additionalContext).toContain('Unreviewed rule.');
  } finally { store.close(); }
});

it('hook management honors Codex selection without touching Claude settings', () => {
  const dir = temporary();
  const env = { ...process.env, CODEX_HOME: path.join(dir, 'codex'), CLAUDE_CONFIG_DIR: path.join(dir, 'claude') };
  const run = (action: string) => execFileSync(process.execPath, [...cliArgs(), 'hook', action, '--agent', 'codex'], { cwd: dir, env, encoding: 'utf8', timeout: 10000 });
  run('install');
  expect(run('status')).toContain('Codex hooks installed');
  run('uninstall');
  expect(run('status')).toContain('Codex hooks not installed');
  expect(fs.existsSync(env.CLAUDE_CONFIG_DIR)).toBe(false);
});
