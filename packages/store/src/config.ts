// ~/.inner-thoughts/config.json. Consent for external analysis is off until
// the developer turns it on (PRD 5E).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultDataDir } from './store.js';

export interface Config {
  consent: { externalAnalysis: boolean };
  excludedRepositories: string[];
  retentionDays: number | null;
  // Sessions that ended within this many days are queued for analysis on
  // ingest. Older ones (the backfill) are analyzed on demand from the UI/CLI.
  autoAnalyzeDays: number;
  // Model passed to `claude -p --model` for Claude Code analysis. An alias
  // ("sonnet", "haiku", "opus") resolves on any provider the CLI is logged into.
  // Pinned so the cost per session is predictable; "default" inherits the
  // CLI's configured model instead. Codex always uses its own default.
  claudeModel: string;
}

export const DEFAULT_CONFIG: Config = {
  consent: { externalAnalysis: false },
  excludedRepositories: [],
  retentionDays: null,
  autoAnalyzeDays: 7,
  claudeModel: 'sonnet',
};

export function configPath(dir = defaultDataDir()): string {
  return path.join(dir, 'config.json');
}

export function loadConfig(dir = defaultDataDir()): Config {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Partial<Config>;
    // Pick supported fields explicitly: legacy API runners and keys must never
    // override the source provider's login.
    return {
      consent: { externalAnalysis: raw.consent?.externalAnalysis === true },
      excludedRepositories: Array.isArray(raw.excludedRepositories) ? raw.excludedRepositories.filter((p) => typeof p === 'string') : [],
      retentionDays: raw.retentionDays ?? DEFAULT_CONFIG.retentionDays,
      autoAnalyzeDays: raw.autoAnalyzeDays ?? DEFAULT_CONFIG.autoAnalyzeDays,
      claudeModel: typeof raw.claudeModel === 'string' && raw.claudeModel.trim() ? raw.claudeModel.trim() : DEFAULT_CONFIG.claudeModel,
    };
  } catch {
    return { ...DEFAULT_CONFIG, consent: { ...DEFAULT_CONFIG.consent }, excludedRepositories: [] };
  }
}

export function saveConfig(cfg: Config, dir = defaultDataDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath(dir), JSON.stringify(cfg, null, 2) + '\n');
}
