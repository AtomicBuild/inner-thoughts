import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, it } from 'vitest';
import { installCodexSkill } from './codex-skill.js';

it('installs a project skill idempotently and preserves custom instructions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-skill-'));
  try {
    const source = path.join(dir, 'source');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'SKILL.md'), 'Bundled instructions');
    const repo = path.join(dir, 'project');
    const target = installCodexSkill(source, repo);
    expect(fs.readFileSync(target, 'utf8')).toBe('Bundled instructions');
    expect(installCodexSkill(source, repo)).toBe(target);
    fs.writeFileSync(target, 'Custom instructions');
    expect(() => installCodexSkill(source, repo)).toThrow('nothing was overwritten');
    expect(fs.readFileSync(target, 'utf8')).toBe('Custom instructions');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
