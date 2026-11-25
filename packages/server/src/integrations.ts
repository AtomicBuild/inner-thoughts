// What the Settings page and `inner-thoughts integrations` show per agent:
// is it on, is it installed on this machine, and what has it contributed.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { claudeProjectsDir } from '@inner-thoughts/adapter-claude-code';
import { cursorProjectsDir } from '@inner-thoughts/adapter-cursor';
import { checkProvider, type ProviderReadiness } from '@inner-thoughts/analysis';
import { INTEGRATIONS, type AgentId, type IntegrationInfo } from '@inner-thoughts/core';
import type { Config, Store } from '@inner-thoughts/store';

export interface IntegrationStatus extends IntegrationInfo {
  enabled: boolean;
  detected: boolean; // the agent left transcripts on this machine
  sessions: number; // already imported
  lastSessionAt: string | null;
  readiness: ProviderReadiness | null; // null when the integration is off or unsupported
}

// Status commands take a second or two: cache so polling pages stay cheap.
const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; value: Promise<ProviderReadiness> }>();
export function providerReadiness(agent: string, fresh = false): Promise<ProviderReadiness> {
  const hit = cache.get(agent);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = checkProvider(agent);
  cache.set(agent, { at: Date.now(), value });
  return value;
}

function dataDir(id: AgentId): string | null {
  if (id === 'claude-code') return claudeProjectsDir();
  if (id === 'cursor') return cursorProjectsDir();
  return path.join(os.homedir(), '.codex', 'sessions');
}

export async function integrationStatuses(store: Store, cfg: Config, fresh = false): Promise<IntegrationStatus[]> {
  const sessions = store.listSessions();
  return Promise.all(INTEGRATIONS.map(async (info) => {
    const mine = sessions.filter((s) => s.agent === info.id);
    const dir = dataDir(info.id);
    return {
      ...info,
      enabled: info.available && cfg.integrations[info.id],
      detected: dir ? fs.existsSync(dir) : false,
      sessions: mine.length,
      lastSessionAt: mine.reduce<string | null>((l, s) => (!l || s.endedAt > l ? s.endedAt : l), null),
      readiness: info.available && cfg.integrations[info.id] ? await providerReadiness(info.id, fresh) : null,
    };
  }));
}
