import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCli } from './cli-path.js';
import { codexMcpServerIds } from './runner.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-path-')); dirs.push(home);
  const install = (dir: string, executable = true) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
    fs.writeFileSync(file, '', { mode: executable ? 0o700 : 0o600 });
    return file;
  };
  return { home, install };
}
it('finds standalone Codex when the app PATH predates installation', () => {
  const { home, install } = setup();
  const file = install(path.join(home, '.local', 'bin'));
  expect(resolveCli('codex', { PATH: '' }, home)).toBe(file);
});
it('preserves an explicit PATH installation over the fallback', () => {
  const { home, install } = setup();
  install(path.join(home, '.local', 'bin'));
  const dir = path.join(home, 'preferred'); const file = install(dir);
  expect(resolveCli('codex', { PATH: dir }, home)).toBe(file);
});
it('supports a custom standalone installation directory', () => {
  const { home, install } = setup();
  const dir = path.join(home, 'custom'); const file = install(dir);
  expect(resolveCli('codex', { PATH: '', CODEX_INSTALL_DIR: dir }, home)).toBe(file);
});
it.skipIf(process.platform === 'win32')('skips files that cannot be executed', () => {
  const { home, install } = setup(); install(path.join(home, '.local', 'bin'), false);
  expect(resolveCli('codex', { PATH: '' }, home)).toBe('codex');
});

describe('codexMcpServerIds', () => {
  it('finds servers declared as tables, sub-tables and keys of [mcp_servers]', () => {
    const toml = [
      'model = "x" # [mcp_servers.commented]',
      '[mcp_servers.docs]', 'command = "a"',
      '[mcp_servers.docs.env]', 'K = "v"',
      '[mcp_servers]', 'github = { command = "gh-mcp" }', '"quoted-id" = { command = "q" }',
      '[profiles.fast]', 'model = "y"',
    ].join('\n');
    expect(codexMcpServerIds(toml).sort()).toEqual(['docs', 'github', 'quoted-id']);
  });

  it('keeps quoted ids containing dots whole', () => {
    expect(codexMcpServerIds('[mcp_servers."has.dot"]\ncommand = "x"\n[mcp_servers.\'single.q\'.env]')).toEqual(['has.dot', 'single.q']);
  });

  it('finds nothing in a config without MCP servers', () => {
    expect(codexMcpServerIds('model = "x"\n[profiles.a]\nmodel = "y"')).toEqual([]);
  });
});
