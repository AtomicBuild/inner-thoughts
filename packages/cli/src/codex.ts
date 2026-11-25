import type { Store, Config } from '@inner-thoughts/store';
import { ingest } from './ingest.js';
import { createRequire } from 'node:module';

// notify receives one JSON argument, not the Claude hook's stdin envelope.
export function captureCodexTurn(store: Store, config: Config, input: string, options: { codexHome?: string; analyze?: boolean; log?: (message: string) => void } = {}) {
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(input); } catch { return null; }
  if (!payload || payload.type !== 'agent-turn-complete' || typeof payload['thread-id'] !== 'string' || !payload['thread-id'].trim()) return null;
  return ingest(store, {
    agent: 'codex', sessionId: payload['thread-id'], codexHome: options.codexHome,
    excludedRepositories: config.excludedRepositories,
    autoAnalyzeDays: options.analyze && config.consent.externalAnalysis ? config.autoAnalyzeDays : undefined,
    log: options.log,
  });
}

export function codexNotifyConfig(argv = process.argv): string {
  const command = argv[1].endsWith('.ts')
    ? [argv[0], '--import', createRequire(import.meta.url).resolve('tsx'), argv[1], 'codex-notify']
    : [argv[0], argv[1], 'codex-notify'];
  // A JSON string array is also a TOML array of basic strings.
  return `notify = ${JSON.stringify(command)}`;
}
