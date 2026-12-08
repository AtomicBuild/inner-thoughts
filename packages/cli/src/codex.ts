import type { Store, Config } from '@inner-thoughts/store';
import { ingest } from './ingest.js';
import { selfArgv } from './hooks.js';

// notify receives one JSON argument, not the Claude hook's stdin envelope.
export function captureCodexTurn(store: Store, config: Config, input: string, options: { codexHome?: string; analyze?: boolean; log?: (message: string) => void } = {}) {
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(input); } catch { return null; }
  if (!payload || payload.type !== 'agent-turn-complete' || typeof payload['thread-id'] !== 'string' || !payload['thread-id'].trim()) return null;
  return ingest(store, {
    agent: 'codex', sessionId: payload['thread-id'], codexHome: options.codexHome,
    excludedRepositories: config.excludedRepositories,
    analyzeSince: config.analyzeSince, sessionEnded: options.analyze !== false,
    autoAnalyzeDays: options.analyze !== false && config.consent.externalAnalysis ? 365 : undefined,
    log: options.log,
  });
}

export function codexNotifyConfig(argv = process.argv): string {
  const command = [...selfArgv(argv), 'codex-notify'];
  // A JSON string array is also a TOML array of basic strings.
  return `notify = ${JSON.stringify(command)}`;
}
