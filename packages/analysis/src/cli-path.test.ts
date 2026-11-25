import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { resolveCli } from './cli-path.js';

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
