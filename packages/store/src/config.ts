// ~/.inner-thoughts/config.json. Consent for external analysis is off until
// the developer turns it on (PRD 5E).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultDataDir } from './store.js';

export interface Config {
  consent: { externalAnalysis: boolean };
  runner: 'claude-cli' | 'anthropic-api';
  models: { small: string; strong: string };
  excludedRepositories: string[];
  retentionDays: number | null;
  // Sessions that ended within this many days are queued for analysis on
  // ingest. Older ones (the backfill) are analyzed on demand from the UI/CLI.
  autoAnalyzeDays: number;
}

export const DEFAULT_CONFIG: Config = {
  consent: { externalAnalysis: false },
  runner: 'claude-cli',
  models: { small: 'haiku', strong: 'sonnet' },
  excludedRepositories: [],
  retentionDays: null,
  autoAnalyzeDays: 7,
};

export function configPath(dir = defaultDataDir()): string {
  return path.join(dir, 'config.json');
}

export function loadConfig(dir = defaultDataDir()): Config {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Partial<Config>;
    return { ...DEFAULT_CONFIG, ...raw, consent: { ...DEFAULT_CONFIG.consent, ...raw.consent }, models: { ...DEFAULT_CONFIG.models, ...raw.models } };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(cfg: Config, dir = defaultDataDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath(dir), JSON.stringify(cfg, null, 2) + '\n');
}
