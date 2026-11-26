import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_CONFIG, loadConfig, saveConfig, setConsent } from './config.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('analysis consent', () => {
  it('starts the automatic queue when analysis is turned on, not before', () => {
    const now = new Date('2026-11-26T12:00:00.000Z');
    const cfg = setConsent({ ...DEFAULT_CONFIG, consent: { externalAnalysis: false } }, true, now);
    expect(cfg).toMatchObject({ consent: { externalAnalysis: true }, analyzeSince: now.toISOString() });
    // Already on: the cutoff stays where it was.
    expect(setConsent(cfg, true, new Date('2026-12-01T00:00:00.000Z')).analyzeSince).toBe(now.toISOString());
    expect(setConsent(cfg, false).consent.externalAnalysis).toBe(false);
  });

  it('round-trips analyzeSince and ignores a value that is not a date', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-')); dirs.push(dir);
    saveConfig({ ...DEFAULT_CONFIG, analyzeSince: '2026-11-26T12:00:00.000Z' }, dir);
    expect(loadConfig(dir).analyzeSince).toBe('2026-11-26T12:00:00.000Z');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ analyzeSince: 'soon' }));
    expect(loadConfig(dir).analyzeSince).toBeNull();
  });
});

describe('loadConfig', () => {
  it('stops on a config.json it cannot parse, and leaves the file as it was', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-')); dirs.push(dir);
    const file = path.join(dir, 'config.json');
    const text = '{ "excludedRepositories": ["/secret"], "claudeModel": "opus", }\n'; // trailing comma
    fs.writeFileSync(file, text);
    expect(() => loadConfig(dir)).toThrow(ConfigError);
    expect(() => loadConfig(dir)).toThrow(/config\.json is not valid JSON/);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    fs.writeFileSync(file, '[]');
    expect(() => loadConfig(dir)).toThrow(/does not hold a JSON object/);
  });

  it('uses the defaults when there is no config.json yet, or it is empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-')); dirs.push(dir);
    expect(loadConfig(dir)).toEqual(DEFAULT_CONFIG);
    fs.writeFileSync(path.join(dir, 'config.json'), '  \n');
    expect(loadConfig(dir)).toEqual(DEFAULT_CONFIG);
  });
});
