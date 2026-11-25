// Inner Thoughts inside Cursor: the counterpart of packages/claude-mod.
//
// Cursor has no plugin API for panes or bands, so the same journey is built
// from what it does have:
//  - a `sessionStart` hook that adds the approved lessons to the agent's
//    context (best effort: Cursor may drop `additional_context` on some builds);
//  - an MCP server (`inner-thoughts mcp`) whose tools list lessons, show the
//    triage overview, approve/reject, fetch the rule snippet and record
//    feedback, so the agent can run the review inside the chat;
//  - the /inner and /inner-lessons slash commands, which tell the agent how
//    to use those tools.
// Everything is installed under ~/.cursor; nothing is written into repositories.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { renderAsset } from '@inner-thoughts/analysis';
import { lessonsText } from '@inner-thoughts/core';
import { buildOverview } from '@inner-thoughts/server';
import type { Lesson, Store } from '@inner-thoughts/store';
import { cursorHooksPath, selfCommand } from './hooks.js';

export const MCP_NAME = 'inner-thoughts';
export const CONTEXT_HOOK_MARKER = 'cursor-context';

export function lessonsFor(store: Store, repo: string, includePending = false, limit = 20): Lesson[] {
  return store.listLessons({ repository: path.resolve(repo), includePending, limit });
}

// ----------------------------------------------------------- sessionStart hook

// Cursor passes the hook input as JSON on stdin and reads JSON from stdout.
// Anything else on stdout is a parse error for Cursor, so every path prints
// exactly one JSON object and the hook never fails the session.
export function sessionStartOutput(store: Store, stdin: string, includePending: boolean): string {
  try {
    const input = stdin.trim() ? (JSON.parse(stdin) as { workspace_roots?: string[]; cwd?: string }) : {};
    const repo = input.workspace_roots?.[0] ?? input.cwd ?? process.cwd();
    const items = lessonsFor(store, repo, includePending);
    return JSON.stringify(items.length ? { additional_context: lessonsText(items) } : {});
  } catch {
    return '{}';
  }
}

// ------------------------------------------------------------------ MCP server

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (store: Store, args: Record<string, unknown>) => unknown;
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`${name} is required`);
  return v;
};

function findRecommendation(store: Store, prefix: string) {
  const matches = store.listRecommendations().filter((r) => r.id.startsWith(prefix));
  if (matches.length !== 1) throw new Error(matches.length === 0 ? `no recommendation ${prefix}` : `${prefix} matches ${matches.length} recommendations`);
  return matches[0];
}

const repoProp = { type: 'string', description: 'Absolute path of the repository the developer is working in (the workspace folder).' };

export const TOOLS: Tool[] = [
  {
    name: 'inner_lessons',
    description: "Lessons (approved recommendations) Inner Thoughts learned from the developer's past sessions in a repository, plus personal guidelines.",
    inputSchema: { type: 'object', properties: { repo: repoProp, includePending: { type: 'boolean', description: 'Also include recommendations not reviewed yet.' } }, required: ['repo'] },
    run: (store, a) => ({ repository: path.resolve(str(a.repo, 'repo')), lessons: lessonsFor(store, str(a.repo, 'repo'), a.includePending === true) }),
  },
  {
    name: 'inner_overview',
    description: 'Triage view of the journal: recommendations waiting for a verdict, how the week is going (sessions, top friction) and the latest sessions.',
    inputSchema: { type: 'object', properties: { repo: repoProp, scope: { type: 'string', enum: ['repo', 'all'], description: 'This repository or every repository (default repo).' } }, required: ['repo'] },
    run: (store, a) => buildOverview(store, { repository: path.resolve(str(a.repo, 'repo')), scope: a.scope === 'all' ? 'all' : 'repo', weeks: 8 }),
  },
  {
    name: 'inner_review',
    description: 'Record the developer\'s verdict on a recommendation. Only call after the developer has said approve or reject.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Recommendation id or unique prefix.' }, verdict: { type: 'string', enum: ['approve', 'reject', 'pending'] } }, required: ['id', 'verdict'] },
    run: (store, a) => {
      const approval = ({ approve: 'approved', reject: 'rejected', pending: 'pending' } as Record<string, 'approved' | 'rejected' | 'pending'>)[String(a.verdict)];
      if (!approval) throw new Error('verdict must be approve | reject | pending');
      const rec = store.updateRecommendation(findRecommendation(store, str(a.id, 'id')).id, { approval });
      return { id: rec?.id, approval: rec?.approval, proposedAction: rec?.proposedAction };
    },
  },
  {
    name: 'inner_asset',
    description: 'The file snippet an approved recommendation turns into (a rule, a skill, a checklist) for the developer to put in place.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Recommendation id or unique prefix.' } }, required: ['id'] },
    run: (store, a) => {
      const rec = findRecommendation(store, str(a.id, 'id'));
      const journal = store.getJournal(rec.sessionId);
      const session = store.getSession(rec.sessionId);
      if (!journal || !session) throw new Error('the recommendation has no journal entry');
      return { id: rec.id, ...renderAsset(rec, journal.entry, session) };
    },
  },
  {
    name: 'inner_feedback',
    description: 'Record what came of a recommendation after it was approved (for example completed once the rule was put in place).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, value: { type: 'string', enum: ['useful', 'incorrect', 'completed', 'none'] } }, required: ['id', 'value'] },
    run: (store, a) => {
      const value = String(a.value);
      if (!['useful', 'incorrect', 'completed', 'none'].includes(value)) throw new Error('value must be useful | incorrect | completed | none');
      const rec = store.updateRecommendation(findRecommendation(store, str(a.id, 'id')).id, { feedback: value === 'none' ? null : (value as 'useful' | 'incorrect' | 'completed') });
      return { id: rec?.id, feedback: rec?.feedback };
    },
  },
];

type Rpc = { jsonrpc: '2.0'; id?: number | string | null; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };

// One JSON-RPC message in, zero or one out (notifications get no reply).
export function handleRpc(store: Store, msg: Rpc): Record<string, unknown> | null {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: MCP_NAME, version: '0.1.0' },
        instructions: 'Inner Thoughts journal. Pass the workspace folder as `repo`. Never approve or reject without the developer saying so.',
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `unknown tool ${msg.params?.name}`);
      try {
        return reply({ content: [{ type: 'text', text: JSON.stringify(tool.run(store, msg.params?.arguments ?? {}), null, 2) }] });
      } catch (e) {
        return reply({ isError: true, content: [{ type: 'text', text: (e as Error).message }] });
      }
    }
    default:
      return fail(-32601, `method not found: ${msg.method}`);
  }
}

// stdio transport: newline-delimited JSON. stdout carries protocol only.
export function serveMcp(store: Store): void {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const out = handleRpc(store, JSON.parse(line) as Rpc);
        if (out) process.stdout.write(JSON.stringify(out) + '\n');
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n');
      }
    }
  });
  process.stdin.on('end', () => {
    store.close();
    process.exit(0);
  });
}

// ---------------------------------------------------------------- installation

const cursorDir = () => path.dirname(cursorHooksPath());
export const mcpConfigPath = () => path.join(cursorDir(), 'mcp.json');
export const commandsDir = () => path.join(cursorDir(), 'commands');

export const COMMANDS: Record<string, string> = {
  'inner.md': `# Inner Thoughts: review what is waiting

Use the Inner Thoughts MCP tools. Pass the workspace folder as \`repo\`.

1. Call \`inner_overview\` for this repository.
2. In three short lines say: how many recommendations are waiting, how the week is going (sessions and trend), and the top friction.
3. Go through the waiting recommendations one at a time. For each, ask the developer what to do. Keep the question text short (3 or 4 lines, it is shown in a small widget): the proposed action first, then the session it came from (title and 8-character id), then the session's lesson labelled "Lição da sessão" (or "Session lesson" in English). That lesson summarizes the whole session and may not explain this particular recommendation: say so in a few words next to it, never present it as the reason for the action. Offer exactly these four options, in this order, and keep all of them, written in the language the developer is using (for Portuguese: Aprovar, Rejeitar, Pular (depois), Por quê?):
   - Approve
   - Reject
   - Skip (later): move on to the next recommendation without recording anything; this one goes to the back of the queue.
   - Why?: give the session lesson and the session in full, record nothing, then ask the same question again.
4. Call \`inner_review\` only after the developer picks Approve or Reject. Never decide for them, and never call it for Skip or Why?.
5. When done, say how many lessons are now in play.
`,
  'inner-lessons.md': `# Inner Thoughts: lessons in play

Use the Inner Thoughts MCP tools. Pass the workspace folder as \`repo\`.

1. Call \`inner_lessons\` for this repository.
2. Summarize: how many lessons, from how many past sessions, how many per kind. Then list them grouped by kind, one line each.
3. If the developer wants to put one in place (a rule, a skill, a checklist), call \`inner_asset\` and show the snippet and the target file name. After they confirm it is in place, call \`inner_feedback\` with \`completed\`.
`,
};

interface McpConfig { mcpServers?: Record<string, { command: string; args?: string[] }>; [k: string]: unknown }

function readJson<T>(p: string): T {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch {
    return {} as T;
  }
}

function writeJson(p: string, value: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (fs.existsSync(p) && !fs.existsSync(`${p}.bak-inner-thoughts`)) fs.copyFileSync(p, `${p}.bak-inner-thoughts`);
  fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');
}

// How to launch this CLI as a subprocess: command + args, so it works from a
// global install, the npx cache or `tsx` inside the repository.
function selfArgv(): { command: string; args: string[] } {
  const entry = process.argv[1];
  return entry.endsWith('.ts') ? { command: 'npx', args: ['tsx', entry] } : { command: process.execPath, args: [entry] };
}

export function installCursorMod(): { hooks: string; mcp: string; commands: string[] } {
  // sessionStart hook, next to the stop hook the importer already owns.
  const hp = cursorHooksPath();
  const h = readJson<{ version?: number; hooks?: Record<string, Array<{ command: string }>> }>(hp);
  h.version ??= 1;
  h.hooks ??= {};
  h.hooks.sessionStart = [...(h.hooks.sessionStart ?? []).filter((e) => !e.command.includes(CONTEXT_HOOK_MARKER)), { command: `${selfCommand()} ${CONTEXT_HOOK_MARKER}` }];
  writeJson(hp, h);

  const mp = mcpConfigPath();
  const m = readJson<McpConfig>(mp);
  m.mcpServers = { ...m.mcpServers, [MCP_NAME]: { ...selfArgv(), args: [...selfArgv().args, 'mcp'] } };
  writeJson(mp, m);

  fs.mkdirSync(commandsDir(), { recursive: true });
  const written: string[] = [];
  for (const [file, text] of Object.entries(COMMANDS)) {
    const target = path.join(commandsDir(), file);
    // Never overwrite a command the developer wrote with the same name.
    if (fs.existsSync(target) && !fs.readFileSync(target, 'utf8').startsWith(text.split('\n')[0])) continue;
    fs.writeFileSync(target, text);
    written.push(target);
  }
  return { hooks: hp, mcp: mp, commands: written };
}

export function uninstallCursorMod(): void {
  const hp = cursorHooksPath();
  const h = readJson<{ hooks?: Record<string, Array<{ command: string }>> }>(hp);
  if (h.hooks?.sessionStart) {
    h.hooks.sessionStart = h.hooks.sessionStart.filter((e) => !e.command.includes(CONTEXT_HOOK_MARKER));
    if (h.hooks.sessionStart.length === 0) delete h.hooks.sessionStart;
    writeJson(hp, h);
  }
  const mp = mcpConfigPath();
  const m = readJson<McpConfig>(mp);
  if (m.mcpServers?.[MCP_NAME]) {
    delete m.mcpServers[MCP_NAME];
    writeJson(mp, m);
  }
  for (const [file, text] of Object.entries(COMMANDS)) {
    const target = path.join(commandsDir(), file);
    if (fs.existsSync(target) && fs.readFileSync(target, 'utf8').startsWith(text.split('\n')[0])) fs.rmSync(target);
  }
}

export function isCursorModInstalled(): boolean {
  const h = readJson<{ hooks?: Record<string, Array<{ command: string }>> }>(cursorHooksPath());
  const m = readJson<McpConfig>(mcpConfigPath());
  return Boolean((h.hooks?.sessionStart ?? []).some((e) => e.command.includes(CONTEXT_HOOK_MARKER)) && m.mcpServers?.[MCP_NAME]);
}
