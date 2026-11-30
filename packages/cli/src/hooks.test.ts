import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { brokenHookEntries, HOOK_FLAG, hookEntry, installHook, isHookInstalled, selfCommand, SettingsError, uninstallHook } from './hooks.js';

let dir = '';
const settingsFile = () => path.join(dir, 'settings.json');
const read = () => JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
const ours = (s: any) => (s.hooks?.SessionEnd ?? []).flatMap((g: any) => g.hooks).filter((h: any) => h.command.includes('session-end'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Claude Code hook', () => {
  it('installs once however often it runs, and uninstall removes it', () => {
    fs.writeFileSync(settingsFile(), JSON.stringify({ model: 'opus', hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
    installHook();
    installHook();
    expect(ours(read())).toHaveLength(1);
    expect(ours(read())[0].command).toContain(HOOK_FLAG);
    expect(isHookInstalled()).toBe(true);
    expect(read().model).toBe('opus');

    expect(uninstallHook()).toBe(1);
    expect(isHookInstalled()).toBe(false);
    expect(read().hooks.SessionEnd).toBeUndefined();
    expect(read().hooks.Stop).toHaveLength(1);
    expect(uninstallHook()).toBe(0);
  });

  it('cleans up entries written before the marker flag existed', () => {
    const legacy = { type: 'command', command: '"/usr/local/bin/node" "/usr/local/lib/node_modules/inner-thoughts/dist/inner-thoughts.js" session-end', timeout: 30 };
    fs.writeFileSync(settingsFile(), JSON.stringify({ hooks: { SessionEnd: [{ matcher: '', hooks: [legacy] }, { matcher: '', hooks: [legacy] }] } }));
    expect(isHookInstalled()).toBe(true);
    installHook();
    expect(ours(read())).toHaveLength(1);
    expect(ours(read())[0].command).toContain(HOOK_FLAG);
  });

  it("keeps the developer's own commands that share a group with ours", () => {
    const mine = { type: 'command', command: 'say done' };
    fs.writeFileSync(settingsFile(), JSON.stringify({ hooks: { SessionEnd: [{ matcher: '', hooks: [mine, hookEntry().hooks[0]] }] } }));
    expect(uninstallHook()).toBe(1);
    expect(read().hooks.SessionEnd).toEqual([{ matcher: '', hooks: [mine] }]);
  });

  it('refuses to touch a settings file it cannot parse', () => {
    const original = '{\n  // my comment\n  "model": "opus",\n}\n';
    fs.writeFileSync(settingsFile(), original);
    expect(() => installHook()).toThrow(SettingsError);
    expect(() => uninstallHook()).toThrow(SettingsError);
    expect(fs.readFileSync(settingsFile(), 'utf8')).toBe(original);
    expect(isHookInstalled()).toBe(false);
  });

  it('keeps the first backup: the file as it was before Inner Thoughts', () => {
    fs.writeFileSync(settingsFile(), JSON.stringify({ model: 'opus' }));
    const { backup } = installHook();
    installHook();
    expect(JSON.parse(fs.readFileSync(backup!, 'utf8'))).toEqual({ model: 'opus' });
  });

  it('creates the settings file when there is none', () => {
    const { backup } = installHook();
    expect(backup).toBeNull();
    expect(ours(read())).toHaveLength(1);
  });
});

describe('hook command', () => {
  it('falls back to the node on PATH when the Node that installed it is gone', () => {
    const script = path.join(dir, 'cli.mjs');
    fs.writeFileSync(script, 'console.log(process.argv.slice(2).join(" "))\n');
    const command = `${selfCommand(script, path.join(dir, 'removed-node-version', 'node'), 'darwin')} session-end ${HOOK_FLAG}`;
    const out = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` } });
    expect(out.trim()).toBe(`session-end ${HOOK_FLAG}`);
  });

  it('keeps the plain form on Windows and for tsx in the repository', () => {
    expect(selfCommand('C:\\it\\cli.js', 'C:\\node.exe', 'win32')).toBe('"C:\\node.exe" "C:\\it\\cli.js"');
    expect(selfCommand('/repo/packages/cli/src/index.ts')).toBe('npx tsx "/repo/packages/cli/src/index.ts"');
  });

  it('reports an installed hook whose CLI file no longer exists', () => {
    const gone = path.join(dir, 'gone', 'inner-thoughts.js');
    const command = `${selfCommand(gone, process.execPath, 'darwin')} session-end ${HOOK_FLAG}`;
    fs.writeFileSync(settingsFile(), JSON.stringify({ hooks: { SessionEnd: [{ matcher: '', hooks: [{ type: 'command', command }] }] } }));
    expect(brokenHookEntries()).toEqual([gone]);
    installHook(); // rewritten with the CLI that runs this test
    expect(brokenHookEntries()).toEqual([]);
  });
});
