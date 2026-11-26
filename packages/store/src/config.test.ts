import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, configPath, loadConfig, saveConfig } from './config.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function dataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-config-'));
  dirs.push(dir);
  return dir;
}

describe('loadConfig', () => {
  it('drops the removed runner and small/strong model settings from an older config file', () => {
    const dir = dataDir();
    fs.writeFileSync(configPath(dir), JSON.stringify({
      consent: { externalAnalysis: true },
      runner: 'anthropic-api',
      models: { small: 'haiku', strong: 'sonnet' },
      excludedRepositories: ['/work/secret', 42],
      autoAnalyzeDays: 3,
    }));
    const cfg = loadConfig(dir);
    expect(cfg).toEqual({
      consent: { externalAnalysis: true }, excludedRepositories: ['/work/secret'], retentionDays: null, autoAnalyzeDays: 3,
      claudeModel: DEFAULT_CONFIG.claudeModel, // the legacy `models` map does not set the pinned Claude model
    });
    saveConfig(cfg, dir);
    expect(JSON.parse(fs.readFileSync(configPath(dir), 'utf8'))).not.toHaveProperty('runner');
  });

  it('only treats consent as given when it is exactly true', () => {
    const dir = dataDir();
    fs.writeFileSync(configPath(dir), JSON.stringify({ consent: { externalAnalysis: 'yes' } }));
    expect(loadConfig(dir).consent.externalAnalysis).toBe(false);
  });

  it('falls back to defaults for a missing or corrupt file without sharing the default object', () => {
    const dir = dataDir();
    expect(loadConfig(dir)).toEqual(DEFAULT_CONFIG);
    fs.writeFileSync(configPath(dir), '{not json');
    const cfg = loadConfig(dir);
    cfg.excludedRepositories.push('/x');
    cfg.consent.externalAnalysis = true;
    expect(DEFAULT_CONFIG.excludedRepositories).toEqual([]);
    expect(DEFAULT_CONFIG.consent.externalAnalysis).toBe(false);
  });
});
