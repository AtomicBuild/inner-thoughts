// ~/.inner-thoughts/config.json. Consent for external analysis is off until
// the developer turns it on (PRD 5E).
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentId, IntegrationsConfig } from '@inner-thoughts/core';
import { defaultDataDir } from './store.js';

export interface Config {
  consent: { externalAnalysis: boolean };
  // Which agents to import sessions from. Claude Code and Codex are on by
  // default (as before); Cursor is opt-in.
  integrations: IntegrationsConfig;
  excludedRepositories: string[];
  retentionDays: number | null;
  // Sessions that ended within this many days are queued for analysis on
  // ingest. Older ones (the backfill) are analyzed on demand from the UI/CLI.
  autoAnalyzeDays: number;
}

export const DEFAULT_CONFIG: Config = {
  consent: { externalAnalysis: false },
  integrations: { 'claude-code': true, cursor: false, codex: true },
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
    // Pick supported fields explicitly: legacy API runners and model overrides
    // must never override the source provider's login or model configuration.
    return {
      consent: { externalAnalysis: raw.consent?.externalAnalysis === true },
      integrations: {
        'claude-code': raw.integrations?.['claude-code'] ?? DEFAULT_CONFIG.integrations['claude-code'],
        cursor: raw.integrations?.cursor ?? DEFAULT_CONFIG.integrations.cursor,
        codex: raw.integrations?.codex ?? DEFAULT_CONFIG.integrations.codex,
      },
      excludedRepositories: Array.isArray(raw.excludedRepositories) ? raw.excludedRepositories.filter((p) => typeof p === 'string') : [],
      retentionDays: raw.retentionDays ?? DEFAULT_CONFIG.retentionDays,
      autoAnalyzeDays: raw.autoAnalyzeDays ?? DEFAULT_CONFIG.autoAnalyzeDays,
    };
  } catch {
    return { ...DEFAULT_CONFIG, consent: { ...DEFAULT_CONFIG.consent }, integrations: { ...DEFAULT_CONFIG.integrations }, excludedRepositories: [] };
  }
}

export function saveConfig(cfg: Config, dir = defaultDataDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath(dir), JSON.stringify(cfg, null, 2) + '\n');
}

export function enabledAgents(cfg: Config): AgentId[] {
  return (Object.keys(cfg.integrations) as AgentId[]).filter((id) => cfg.integrations[id]);
}
