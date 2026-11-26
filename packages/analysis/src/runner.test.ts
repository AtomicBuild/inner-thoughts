import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { codexMcpServerIds, createRunner, isAnalysisSupported } from './runner.js';
import { addCost, formatCost } from './cost.js';
import { SCHEMA as observationsSchema } from './prompts/observations.v1.js';
import { SCHEMA as journalSchema } from './prompts/journal.v1.js';
import { analyzeSession } from './pipeline.js';
import { renderJournal } from './render.js';
import { openStore } from '@inner-thoughts/store';
import { Event, Session } from '@inner-thoughts/core';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
const dirs: string[] = [];
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const request = { system: 'Return JSON.', user: 'Review this session.', schema: observationsSchema };
function codexOutput(json: unknown) {
  return [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'item.completed', item: { type: 'reasoning', text: 'Do not parse this' } },
    { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(json) } },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } },
  ].map((event) => JSON.stringify(event)).join('\n');
}
function mockCli(output: string, options: { code?: number; error?: string; inspect?: (args: string[], input: string, cwd: string) => void; hang?: boolean } = {}) {
  vi.mocked(spawn).mockImplementationOnce((_command, args: any, opts: any) => {
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
    child.kill = vi.fn(() => { queueMicrotask(() => child.emit('close', null)); return true; });
    let input = '';
    child.stdin.on('data', (data: Buffer) => { input += data; });
    child.stdin.on('finish', () => {
      options.inspect?.(args, input, opts.cwd);
      if (options.hang) return;
      if (options.error === 'ENOENT') { child.emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })); return; }
      child.stdout.end(output); child.stderr.end(options.error ?? ''); child.emit('close', options.code ?? 0);
    });
    return child;
  });
}

describe('source CLI runners', () => {
  it('routes each source to its own CLI and rejects unsupported providers', () => {
    expect(createRunner({ agent: 'codex' }).kind).toBe('codex-cli');
    expect(createRunner({ agent: 'claude-code' }).kind).toBe('claude-cli');
    expect(() => createRunner({ agent: 'cursor' })).toThrow('not supported');
  });

  it('reports which agents can be analyzed, matching createRunner', () => {
    for (const agent of ['codex', 'claude-code', 'cursor'] as const) {
      let creates = true;
      try { createRunner({ agent }); } catch { creates = false; }
      expect(isAnalysisSupported(agent)).toBe(creates);
    }
  });

  it('ignores Codex event fields of an unexpected type instead of failing the analysis', async () => {
    const events = [
      { type: 'thread.started', model: 42 },
      { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ observations: [] }) } },
      { type: 'turn.completed', usage: { input_tokens: 'many', output_tokens: 7 } },
    ];
    mockCli(events.map((e) => JSON.stringify(e)).join('\n'));
    const result = await createRunner({ agent: 'codex' }).complete(request);
    expect(result).toMatchObject({ json: { observations: [] }, model: 'codex-configured', tokensIn: 0, tokensOut: 7 });
  });

  it('runs Codex analysis with tools, web search, apps and every configured MCP server disabled', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')); dirs.push(home);
    fs.writeFileSync(path.join(home, 'config.toml'), [
      'model = "gpt-configured"',
      '[mcp_servers.docs]', 'command = "docs-mcp"',
      '[mcp_servers.docs.env]', 'TOKEN = "x"',
      '[mcp_servers."has.dot"]', 'command = "x"',
    ].join('\n'));
    vi.stubEnv('CODEX_HOME', home);
    let args: string[] = [];
    mockCli(codexOutput({ observations: [] }), { inspect: (a) => { args = a; } });
    await createRunner({ agent: 'codex' }).complete(request);
    const overrides = args.flatMap((arg, i) => (args[i - 1] === '-c' ? [arg] : []));
    expect(overrides).toEqual([
      'features.shell_tool=false', 'features.apps=false', 'features.view_image=false', 'features.multi_agent=false',
      'web_search="disabled"', 'mcp_servers.docs.enabled=false',
    ]);
    expect(args).toContain('read-only');
    expect(args).not.toContain('--ignore-user-config'); // the configured model and provider still apply
  });

  it('rejects a Claude result that is not an object', async () => {
    mockCli('[1, 2]');
    await expect(createRunner({ agent: 'claude-code' }).complete(request)).rejects.toThrow('invalid analysis JSON');
  });

  it('inherits Codex config/auth, redacts prompts and logs, closes schemas and cleans temporary files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-log-')); dirs.push(dir);
    const key = 'sk-proj-' + 'A1b2'.repeat(12);
    vi.stubEnv('CODEX_HOME', '/test/codex-home');
    for (const schema of [observationsSchema, journalSchema]) {
      let temp = '';
      mockCli(codexOutput({ observations: [] }), { inspect: (args, input, cwd) => {
        temp = cwd;
        expect(args).toContain('--ephemeral'); expect(args).toContain('read-only');
        expect(args).not.toContain('--model'); expect(args).not.toContain('--ignore-user-config');
        expect(input).not.toContain(key);
        const check = (node: any) => {
          if (!node || typeof node !== 'object') return;
          if (node.type === 'object') { expect(node.additionalProperties).toBe(false); expect(node.required).toEqual(Object.keys(node.properties)); }
          Object.values(node).forEach(check);
        };
        check(JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8')));
      } });
      const result = await createRunner({ agent: 'codex', logDir: dir }).complete({ ...request, schema, user: `Review ${key}` });
      expect(result).toMatchObject({ model: 'codex-configured', tokensIn: 100, tokensOut: 20, costUsd: null });
      expect(fs.existsSync(temp)).toBe(false);
      expect(schema).not.toHaveProperty('additionalProperties');
      expect(vi.mocked(spawn).mock.calls.at(-1)![2]).toMatchObject({ env: { CODEX_HOME: '/test/codex-home' } });
    }
    for (const file of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, file), 'utf8')).not.toContain(key);
  });

  it.each([[undefined], ['default'], ['sonnet']])('passes --model only when a Claude model is pinned (%s)', async (claudeModel) => {
    mockCli(JSON.stringify({ structured_output: { observations: [] }, modelUsage: { 'claude-sonnet-5-5': {} } }));
    await createRunner({ agent: 'claude-code', claudeModel }).complete(request);
    const args = vi.mocked(spawn).mock.calls[0][1] as string[];
    if (claudeModel === 'sonnet') expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', 'sonnet']);
    else expect(args).not.toContain('--model');
  });

  it.each([true, false])('parses Claude structured output or legacy result without overriding the model (%s)', async (structured) => {
    mockCli(JSON.stringify({ [structured ? 'structured_output' : 'result']: structured ? { observations: [] } : '{"observations":[]}', modelUsage: { 'configured-claude': {} }, usage: { input_tokens: 10, cache_read_input_tokens: 20, output_tokens: 5 } }));
    const result = await createRunner({ agent: 'claude-code' }).complete(request);
    expect(result).toMatchObject({ json: { observations: [] }, model: 'configured-claude', tokensIn: 30 });
    const args = vi.mocked(spawn).mock.calls[0][1] as string[];
    expect(args).not.toContain('--model'); expect(args).toContain('--no-session-persistence');
    expect(vi.mocked(spawn).mock.calls[0][2]).toMatchObject({ env: { INNER_THOUGHTS_HOOK_ACTIVE: '1' } });
  });

  it.each(['codex', 'claude-code'])('reports missing %s CLI with setup guidance', async (agent) => {
    mockCli('', { error: 'ENOENT' });
    await expect(createRunner({ agent }).complete(request)).rejects.toThrow('Install it and sign in');
  });

  it.each([
    ['not json', 'invalid event stream'],
    [JSON.stringify({ type: 'turn.failed', error: { message: 'Login required' } }), 'Login required'],
    [JSON.stringify({ type: 'error', message: 'failed' }), 'did not complete'],
    [codexOutput(null), 'invalid analysis JSON'],
    [JSON.stringify({ type: 'turn.completed' }), 'invalid analysis JSON'],
  ])('rejects incomplete or malformed Codex output', async (output, error) => {
    mockCli(output);
    await expect(createRunner({ agent: 'codex' }).complete(request)).rejects.toThrow(error);
    const opts = vi.mocked(spawn).mock.calls[0][2] as { cwd: string };
    expect(fs.existsSync(opts.cwd)).toBe(false);
  });

  it('reports CLI failure and redacts credentials echoed on stderr', async () => {
    const key = 'sk-proj-' + 'A1b2'.repeat(12);
    mockCli('', { code: 1, error: `login failed ${key}` });
    const error = await createRunner({ agent: 'codex' }).complete(request).catch((e: Error) => e);
    expect((error as Error).message).toContain('Check your CLI login');
    expect((error as Error).message).not.toContain(key);
  });

  it('terminates stalled analysis and removes temporary files', async () => {
    vi.useFakeTimers(); mockCli('', { hang: true });
    const result = createRunner({ agent: 'codex' }).complete(request).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(300_000);
    expect((await result as Error).message).toContain('timed out');
    const opts = vi.mocked(spawn).mock.calls[0][2] as { cwd: string };
    expect(fs.existsSync(opts.cwd)).toBe(false);
  });
  it('persists observations and recommendations through the full analysis pipeline', async () => {
    const runner = createRunner({ agent: 'codex' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-pipeline-')); dirs.push(dir);
    const store = openStore(dir);
    try {
      store.upsertSession(Session.parse({ id: 's1', developer: 'dev', agent: 'codex', startedAt: '2026-11-01T10:00:00Z', endedAt: '2026-11-01T10:01:00Z', sourcePath: '/test' }),
        [Event.parse({ id: 'u1', sessionId: 's1', type: 'user_message', role: 'user', timestamp: '2026-11-01T10:00:00Z', content: 'Fix failing tests' }),
          ...[1, 2, 3].map((n) => Event.parse({ id: `c${n}`, sessionId: 's1', type: 'tool_call', role: 'assistant', timestamp: '2026-11-01T10:00:01Z', content: '', toolName: 'Bash', toolInput: '{"command":"pnpm test"}', toolUseId: `call${n}` }))]);
      mockCli(codexOutput({ observations: [{ _reasoning: 'Task scope', category: 'effective-practice', description: 'Ran tests.', suspected_root_cause: 'developer', confidence: 0.9, evidence: ['e2'] }] }));
      mockCli(codexOutput({ task: 'Fix tests', successes: [{ text: 'Ran tests', evidence: ['e2'] }], friction: [], improvements: [], learning: 'Check tests before editing', suggested_action: null, recommendations: [{ proposed_action: 'Run tests before editing', asset_type: 'checklist' }] }));
      const result = await analyzeSession(store, 's1', { runner });
      expect(result.observations).toHaveLength(1);
      expect(result.recommendations).toHaveLength(1);
      expect(result.costUsd).toBeNull();
      expect(renderJournal(result, store.getEvents('s1'))).toContain('cost not reported');
      expect(store.listRecommendations()).toHaveLength(1);
      expect(store.observationCounts(null, null)).toHaveLength(1);
      expect(store.getSession('s1')!.status).toBe('analyzed');
      expect(store.db.prepare('SELECT model, tokens_in, tokens_out, cost_usd FROM analyzer_runs').all()).toEqual([
        { model: 'codex-configured', tokens_in: 100, tokens_out: 20, cost_usd: null },
        { model: 'codex-configured', tokens_in: 100, tokens_out: 20, cost_usd: null },
      ]);
    } finally { store.close(); }
  });
});

describe('cost helpers', () => {
  it('formats known and unknown costs', () => {
    expect(formatCost(0.12345)).toBe('$0.123');
    expect(formatCost(0.12345, 4)).toBe('$0.1235');
    expect(formatCost(null)).toBe('not reported by provider');
  });

  it('keeps a total unknown once any part is unknown', () => {
    expect(addCost(0.1, 0.2)).toBeCloseTo(0.3);
    expect(addCost(0.1, null)).toBeNull();
    expect(addCost(null, 0.2)).toBeNull();
  });
});
