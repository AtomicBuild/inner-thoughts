// Coding agents Inner Thoughts can read sessions from. `available: false`
// means the id is reserved but no adapter exists yet.
import type { AgentId } from './schema.js';

export interface IntegrationInfo {
  id: AgentId;
  name: string;
  available: boolean;
  // How analysis reaches a model for sessions from this agent: always the
  // agent's own login and model, never a model picked in this app.
  analysis: string;
  hookCommand: string | null;
}

export const INTEGRATIONS: IntegrationInfo[] = [
  { id: 'claude-code', name: 'Claude Code', available: true, analysis: 'Your Claude Code login (claude -p)', hookCommand: 'inner-thoughts hook install' },
  { id: 'cursor', name: 'Cursor', available: true, analysis: 'Your Cursor login (cursor-agent -p) and the model Cursor is set to', hookCommand: 'inner-thoughts hook install --agent cursor' },
  { id: 'codex', name: 'Codex', available: true, analysis: 'Your Codex login and its model', hookCommand: null },
];

export type IntegrationsConfig = Record<AgentId, boolean>;
