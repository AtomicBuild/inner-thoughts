// ~/.inner-thoughts/config.json. Consent for external analysis is off until
// the developer turns it on (PRD 5E).
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defaultDataDir } from './store.js';

export interface Config {
  codexIncludePending?: boolean;
  consent: { externalAnalysis: boolean };
  excludedRepositories: string[];
  // Not used yet: kept so existing config files round-trip.
  retentionDays: number | null;
  // Sessions that ended within this many days are queued for analysis on
  // ingest. Older ones (the backfill) are analyzed on demand from the UI/CLI.
  autoAnalyzeDays: number;
  // Model passed to `claude -p --model` for Claude Code analysis. An alias
  // ("sonnet", "haiku", "opus") resolves on any provider the CLI is logged into.
  // Pinned so the cost per session is predictable; "default" inherits the
  // CLI's configured model instead. Codex always uses its own default.
  claudeModel: string;
  // Only sessions that ended at or after this moment are queued on their own
  // (ingest, the SessionEnd hook). Set when analysis is turned on and by the
  // backfill answer in `init`, so past sessions are analyzed only when the
  // developer asked for them. null: no lower bound (configs written before it existed).
  analyzeSince: string | null;
}

export const DEFAULT_CONFIG: Config = {
  codexIncludePending: false,
  consent: { externalAnalysis: false },
  excludedRepositories: [],
  retentionDays: null,
  autoAnalyzeDays: 7,
  claudeModel: 'sonnet',
  analyzeSince: null,
};

export function configPath(dir = defaultDataDir()): string {
  return path.join(dir, 'config.json');
}

// Raised when config.json exists but cannot be used. Falling back to the
// defaults would let the next saveConfig overwrite the developer's file
// (exclusions, claudeModel, analyzeSince), so callers stop and say why.
export class ConfigError extends Error {}

const defaults = (): Config => ({ ...DEFAULT_CONFIG, consent: { ...DEFAULT_CONFIG.consent }, excludedRepositories: [] });

export function loadConfig(dir = defaultDataDir()): Config {
  const p = configPath(dir);
  let text: string;
  try {
    text = fs.readFileSync(p, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return defaults();
    throw new ConfigError(`cannot read ${p}: ${(e as Error).message}`);
  }
  if (!text.trim()) return defaults();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${p} is not valid JSON (${(e as Error).message}); fix it, or delete it to start from the defaults`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ConfigError(`${p} does not hold a JSON object; fix it, or delete it to start from the defaults`);
  const raw = parsed as Partial<Config>;
  // Pick supported fields explicitly: legacy API runners and keys must never
  // override the source provider's login.
  return {
    codexIncludePending: raw.codexIncludePending === true,
    consent: { externalAnalysis: raw.consent?.externalAnalysis === true },
    excludedRepositories: Array.isArray(raw.excludedRepositories) ? raw.excludedRepositories.filter((p) => typeof p === 'string') : [],
    retentionDays: typeof raw.retentionDays === 'number' && raw.retentionDays > 0 ? raw.retentionDays : DEFAULT_CONFIG.retentionDays,
    autoAnalyzeDays: typeof raw.autoAnalyzeDays === 'number' && Number.isFinite(raw.autoAnalyzeDays) && raw.autoAnalyzeDays >= 0 ? raw.autoAnalyzeDays : DEFAULT_CONFIG.autoAnalyzeDays,
    claudeModel: typeof raw.claudeModel === 'string' && raw.claudeModel.trim() ? raw.claudeModel.trim() : DEFAULT_CONFIG.claudeModel,
    analyzeSince: typeof raw.analyzeSince === 'string' && !Number.isNaN(Date.parse(raw.analyzeSince)) ? raw.analyzeSince : DEFAULT_CONFIG.analyzeSince,
  };
}

// Turns external analysis on or off. Turning it on starts the automatic queue
// from now: sessions that ended before are analyzed only when asked for
// (`init --backfill`, Analyze in the UI, `analyze <id>`).
export function setConsent(cfg: Config, on: boolean, now = new Date()): Config {
  if (on && !cfg.consent.externalAnalysis) cfg.analyzeSince = now.toISOString();
  cfg.consent.externalAnalysis = on;
  return cfg;
}

export function saveConfig(cfg: Config, dir = defaultDataDir()): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath(dir), JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
}
