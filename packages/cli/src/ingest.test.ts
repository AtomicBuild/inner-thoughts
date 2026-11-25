import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openStore, type Store } from '@inner-thoughts/store';
import { ingest } from './ingest.js';

const claudeFixtures = path.join(import.meta.dirname, '..', '..', 'adapter-claude-code', 'src', '__fixtures__', 'projects');
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function tmp(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
function store() {
  const s = openStore(tmp('ingest-store-'));
  stores.push(s);
  return s;
}

describe('ingest', () => {
  it('still imports Claude Code sessions when Codex discovery fails', () => {
    const codexHome = tmp('codex-broken-');
    fs.writeFileSync(path.join(codexHome, 'sessions'), 'not a directory'); // readdir throws ENOTDIR
    const s = store();
    const r = ingest(s, { agent: 'all', baseDir: claudeFixtures, codexHome });
    expect(r.ingested).toBe(1);
    expect(s.hasSession('s1')).toBe(true);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^Codex sessions skipped: /);
  });

  it('queues nothing when the caller passes no analysis window', () => {
    const s = store();
    const r = ingest(s, { baseDir: claudeFixtures });
    expect(r.ingested).toBe(1);
    expect(r.queued).toBe(0);
    expect(s.countJobs('analyze').pending).toBe(0);
  });
});
