#!/usr/bin/env node
import { Command, Option } from 'commander';
import * as path from 'node:path';
import { openStore, defaultDataDir, loadConfig, saveConfig, configPath, enabledAgents } from '@inner-thoughts/store';
import { INTEGRATIONS, type AgentId } from '@inner-thoughts/core';
import { analyzeSession, createRunner, renderAsset, renderJournal } from '@inner-thoughts/analysis';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { startServer } from '@inner-thoughts/server';
import * as readline from 'node:readline/promises';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { ingest } from './ingest.js';
import { installCursorMod, isCursorModInstalled, serveMcp, sessionStartOutput, uninstallCursorMod } from './cursor-mod.js';
import { claudeSettingsPath, cursorHookEntry, cursorHooksPath, hookEntry, installCursorHook, installHook, isCursorHookInstalled, isHookInstalled, uninstallCursorHook, uninstallHook } from './hooks.js';
import { buildOverview, weeklyReflection, integrationStatuses } from '@inner-thoughts/server';

// Dev: packages/cli/src → packages/web/dist. Packed: dist/ → web/ next to it.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = [path.resolve(HERE, '../../web/dist'), path.resolve(HERE, '../web')].find((p) => fs.existsSync(p)) ?? path.resolve(HERE, '../web');

const program = new Command()
  .name('inner-thoughts')
  .description('Engineering journal built from your coding-agent sessions. Local only.')
  .version('0.0.1');

program
  .command('ingest')
  .description('Import new or changed Claude Code, Codex and Cursor sessions into the local store')
  .addOption(new Option('--agent <agent>', 'session source (default: the enabled integrations; --base-dir selects Claude)').choices(['claude-code', 'codex', 'cursor', 'all']))
  .option('--session <id>', 'only this session id')
  .option('--base-dir <dir>', 'Claude projects directory (default: ~/.claude/projects)')
  .option('--codex-home <dir>', 'Codex home containing sessions/ and archived_sessions/ (default: CODEX_HOME or ~/.codex)')
  .option('--cursor-dir <dir>', 'Cursor projects directory (default: ~/.cursor/projects)')
  .option('--exclude <path...>', 'repository paths to skip')
  .option('-q, --quiet', 'no per-session output')
  .option('--no-analyze', 'do not queue recent sessions for analysis')
  .action((opts: { agent?: AgentId | 'all'; session?: string; baseDir?: string; codexHome?: string; cursorDir?: string; exclude?: string[]; quiet?: boolean; analyze: boolean }) => {
    const store = openStore();
    const cfg = loadConfig();
    try {
      const r = ingest(store, {
        agent: opts.agent,
        sessionId: opts.session,
        baseDir: opts.baseDir,
        codexHome: opts.codexHome,
        cursorDir: opts.cursorDir,
        agents: enabledAgents(cfg),
        excludedRepositories: [...cfg.excludedRepositories, ...(opts.exclude ?? [])],
        autoAnalyzeDays: opts.analyze ? cfg.autoAnalyzeDays : undefined,
        log: opts.quiet ? undefined : (m) => console.log(m),
      });
      console.log(
        `discovered ${r.discovered} · ingested ${r.ingested} · unchanged ${r.skipped} · empty ${r.empty} · excluded ${r.excluded} · redactions ${r.redactions} · queued ${r.queued}`,
      );
    } finally {
      store.close();
    }
  });

program
  .command('status')
  .description('List captured sessions')
  .action(() => {
    const store = openStore();
    try {
      const rows = store.listSessions();
      if (rows.length === 0) {
        console.log(`No sessions yet. Run \`inner-thoughts ingest\`. (store: ${defaultDataDir()})`);
        return;
      }
      const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
      console.log(`${rows.length} sessions in ${defaultDataDir()}\n`);
      console.log('date        id        msgs tools errs  tok in   tok out  title');
      for (const s of rows) {
        const repo = s.repository?.split('/').pop() ?? '';
        console.log(
          [
            s.startedAt.slice(0, 10),
            s.id.slice(0, 8),
            String(s.userMessages).padStart(4),
            String(s.toolCalls).padStart(5),
            String(s.toolErrors).padStart(4),
            fmt(s.tokensIn).padStart(7),
            fmt(s.tokensOut).padStart(8),
            ` ${s.title ?? ''}${s.title ? ' ' : ''}[${repo}]`,
          ].join(' '),
        );
      }
    } finally {
      store.close();
    }
  });

program
  .command('analyze')
  .description('Analyze a captured session and print its journal entry')
  .argument('<session>', 'session id (or unique prefix)')
  .option('--force', 're-analyze even if already analyzed')
  .option('--signals-only', 'skip the LLM even if consent is given')
  .action(async (prefix: string, opts: { force?: boolean; signalsOnly?: boolean }) => {
    const store = openStore();
    const cfg = loadConfig();
    try {
      const match = store.listSessions().filter((s) => s.id.startsWith(prefix));
      if (match.length !== 1) {
        console.error(match.length === 0 ? `no session starts with ${prefix}` : `${match.length} sessions start with ${prefix}; be more specific`);
        process.exitCode = 1;
        return;
      }
      const id = match[0].id;
      if (match[0].status === 'analyzed' && !opts.force) {
        console.error(`session ${id.slice(0, 8)} already analyzed; use --force to redo`);
        process.exitCode = 1;
        return;
      }
      const useLlm = cfg.consent.externalAnalysis && !opts.signalsOnly;
      const runner = useLlm ? createRunner({ agent: match[0].agent, logDir: path.join(defaultDataDir(), 'outbound') }) : null;
      if (!useLlm) console.error('external analysis is off (run `inner-thoughts config consent on`); computing signals only');
      const result = await analyzeSession(store, id, { runner, log: (m) => console.error(`· ${m}`) });
      console.log(renderJournal(result, store.getEvents(id)));
    } finally {
      store.close();
    }
  });

program
  .command('open')
  .description('Import new sessions, start the local journal server and open it in the browser')
  .option('-p, --port <port>', 'port', '4747')
  .option('--no-browser', 'do not open the browser')
  .option('--no-ingest', 'start the UI without importing sessions or queuing new analyses')
  .action((opts: { port: string; browser: boolean; ingest: boolean }) => {
    const store = openStore();
    const cfg = loadConfig();
    if (opts.ingest) {
      const r = ingest(store, { agents: enabledAgents(cfg), excludedRepositories: cfg.excludedRepositories, autoAnalyzeDays: cfg.autoAnalyzeDays });
      console.log(`ingest: ${r.ingested} new/changed, ${r.skipped} unchanged, ${r.queued} queued for analysis`);
    }
    const { url } = startServer({ store, webDist: WEB_DIST, importSessions: () => { const c = loadConfig(); return ingest(store, { agents: enabledAgents(c), excludedRepositories: c.excludedRepositories, autoAnalyzeDays: c.autoAnalyzeDays }); }, port: Number(opts.port), log: (m) => console.log(`· ${m}`) });
    console.log(`Inner Thoughts at ${url}  (Ctrl+C to stop)`);
    if (!cfg.consent.externalAnalysis) console.log('analysis is off: enable it in Settings or with `inner-thoughts config consent on`');
    if (opts.browser) exec(`${process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'} ${url}`);
  });

async function ask(question: string, def: boolean): Promise<boolean> {
  if (!process.stdin.isTTY) return def;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${question} ${def ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
  rl.close();
  return a === '' ? def : a === 'y' || a === 'yes';
}

program
  .command('init')
  .description('Set up the local store, pick your coding agents, install their hooks and set analysis consent')
  .option('-y, --yes', 'accept defaults without asking (hook on, consent unchanged)')
  .option('--consent <on|off>', 'set analysis consent without asking')
  .option('--integrations <list>', 'agents to import from, comma-separated: claude-code,cursor (default: ask)')
  .option('--no-hook', 'do not install the Claude Code / Cursor hooks')
  .action(async (opts: { yes?: boolean; consent?: string; integrations?: string; hook: boolean }) => {
    const dir = defaultDataDir();
    const store = openStore();
    const cfg = loadConfig();
    console.log(`Data directory: ${dir} (local SQLite, nothing leaves this machine unless you consent below)`);

    // Which agents to read sessions from. Detected ones default to on.
    const statuses = await integrationStatuses(store, cfg);
    if (opts.integrations !== undefined) {
      const wanted = new Set(opts.integrations.split(',').map((x) => x.trim()));
      for (const st of statuses) cfg.integrations[st.id] = st.available && wanted.has(st.id);
    } else {
      console.log('\nWhich coding agents do you use? Sessions are only read from the ones you pick.');
      for (const st of statuses) {
        if (!st.available) {
          console.log(`  ${st.name}: coming soon`);
          continue;
        }
        const label = `Import ${st.name} sessions${st.detected ? '' : ' (not found on this machine)'}?`;
        cfg.integrations[st.id] = opts.yes ? st.detected : await ask(label, st.detected);
      }
    }
    saveConfig(cfg);
    console.log(`integrations: ${enabledAgents(cfg).join(', ') || 'none'}`);

    if (opts.hook && cfg.integrations['claude-code']) {
      const entry = hookEntry();
      console.log(`\nClaude Code hook to add to ${claudeSettingsPath()} under hooks.SessionEnd:\n${JSON.stringify(entry, null, 2)}`);
      if (isHookInstalled()) console.log('(already installed; it will be refreshed)');
      const ok = opts.yes || (await ask('Install this hook?', true));
      if (ok) {
        const { path: p } = installHook();
        console.log(`hook installed in ${p} (backup: ${p}.bak-inner-thoughts)`);
      } else console.log('hook skipped; run `inner-thoughts init` again later or use `inner-thoughts open` to import manually');
    }

    if (opts.hook && cfg.integrations.cursor) {
      console.log(`\nCursor hook to add to ${cursorHooksPath()} under hooks.stop:\n${JSON.stringify(cursorHookEntry(), null, 2)}`);
      if (isCursorHookInstalled()) console.log('(already installed; it will be refreshed)');
      if (opts.yes || (await ask('Install this hook?', true))) {
        const { path: p } = installCursorHook();
        console.log(`hook installed in ${p} (backup: ${p}.bak-inner-thoughts)`);
      } else console.log('Cursor hook skipped');
    }

    if (opts.consent === 'on' || opts.consent === 'off') cfg.consent.externalAnalysis = opts.consent === 'on';
    else if (!opts.yes) {
      console.log(`\nJournal entries need a model. With consent, redacted session digests are sent through the agent that produced them: your Claude Code, Codex or Cursor login and the model it is set to. Everything sent is logged in ${path.join(dir, 'outbound')}.`);
      cfg.consent.externalAnalysis = await ask('Enable analysis?', cfg.consent.externalAnalysis);
    }
    saveConfig(cfg);
    console.log(`analysis consent: ${cfg.consent.externalAnalysis ? 'on' : 'off'}`);

    const r = ingest(store, { agents: enabledAgents(cfg), excludedRepositories: cfg.excludedRepositories, autoAnalyzeDays: cfg.autoAnalyzeDays });
    console.log(`imported ${r.ingested} sessions (${r.queued} recent ones queued for analysis, ${r.redactions} redactions)`);
    store.close();
    console.log('\nNext: `inner-thoughts open` to browse the journal.');
  });

program
  .command('session-end', { hidden: true })
  .description('Claude Code SessionEnd / Cursor stop hook: import the session and analyze it in the background')
  .option('--agent <agent>', 'claude-code | cursor', 'claude-code')
  .action(async (opts: { agent: string }) => {
    if (process.env.INNER_THOUGHTS_HOOK_ACTIVE) return; // our own claude -p / cursor-agent runs end sessions too
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    let payload: { session_id?: string; conversation_id?: string; transcript_path?: string } = {};
    try {
      payload = JSON.parse(input) as typeof payload;
    } catch {
      return;
    }
    const logPath = path.join(defaultDataDir(), 'hook.log');
    const log = (m: string) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${m}\n`);
    try {
      const store = openStore();
      const cfg = loadConfig();
      const cursor = opts.agent === 'cursor';
      const sessionId = cursor ? payload.conversation_id : payload.session_id;
      // A Cursor `stop` fires after every turn, so the session is not done: import only.
      const agent = cursor ? 'cursor' : 'claude-code';
      if (!cfg.integrations[agent]) return log(`session-end ${agent}: integration is off, skipped`);
      const r = ingest(store, { sessionId, agents: [agent], excludedRepositories: cfg.excludedRepositories, autoAnalyzeDays: cursor ? undefined : 365 });
      store.close();
      log(`session-end ${opts.agent} ${sessionId}: ingested ${r.ingested}, queued ${r.queued}`);
      if (r.queued && cfg.consent.externalAnalysis) {
        const out = fs.openSync(logPath, 'a');
        const child = spawn(process.argv[0], [process.argv[1], 'work'], { detached: true, stdio: ['ignore', out, out], env: { ...process.env, INNER_THOUGHTS_HOOK_ACTIVE: '1' } });
        child.unref();
      }
    } catch (e) {
      log(`session-end failed: ${(e as Error).message}`);
    }
  });

program
  .command('work')
  .description('Process queued analyses until the queue is empty')
  .action(async () => {
    const store = openStore();
    const cfg = loadConfig();
    if (!cfg.consent.externalAnalysis) {
      console.log('analysis consent is off; nothing to do');
      store.close();
      return;
    }
    let job;
    while ((job = store.nextJob('analyze'))) {
      const sessionId = String(job.payload.sessionId);
      const session = store.getSession(sessionId);
      if (!session || (session.status === 'analyzed' && !job.payload.force)) {
        store.finishJob(job.id, session ? undefined : 'session not found');
        continue;
      }
      try {
        const runner = createRunner({ agent: session.agent, logDir: path.join(defaultDataDir(), 'outbound') });
        const r = await analyzeSession(store, sessionId, { runner });
        console.log(`${new Date().toISOString()} analyzed ${sessionId.slice(0, 8)} ${session.title ?? ''}: ${r.observations.length} observations, ${r.costUsd === null ? 'cost not reported by provider' : `$${r.costUsd.toFixed(3)}`}`);
        store.finishJob(job.id);
      } catch (e) {
        console.log(`${new Date().toISOString()} failed ${sessionId.slice(0, 8)}: ${(e as Error).message}`);
        store.finishJob(job.id, (e as Error).message);
      }
    }
    store.close();
  });

program
  .command('hook')
  .description('Manage the Claude Code or Cursor hook: status | install | uninstall')
  .argument('[action]', 'status | install | uninstall', 'status')
  .option('--agent <agent>', 'claude-code | cursor', 'claude-code')
  .action((action: string, opts: { agent: string }) => {
    if (opts.agent === 'cursor') {
      if (action === 'install') {
        // The import hook first: it backs up the original hooks.json before the mod edits it.
        console.log(`installed in ${installCursorHook().path}`);
        const mod = installCursorMod();
        console.log(`Cursor mod: sessionStart hook in ${mod.hooks}, MCP server in ${mod.mcp}, commands: ${mod.commands.map((c) => path.basename(c)).join(', ') || 'none written'}`);
        console.log('Restart Cursor so it loads the MCP server and commands (/inner, /inner-lessons).');
      } else if (action === 'uninstall') {
        uninstallCursorHook();
        uninstallCursorMod();
        console.log('removed');
      } else {
        console.log(`hook ${isCursorHookInstalled() ? 'installed' : 'not installed'} (${cursorHooksPath()})`);
        console.log(`mod (lessons hook, MCP server, commands) ${isCursorModInstalled() ? 'installed' : 'not installed'}`);
      }
      return;
    }
    if (action === 'install') {
      const { path: p } = installHook();
      console.log(`installed in ${p}`);
    } else if (action === 'uninstall') {
      uninstallHook();
      console.log('removed');
    } else console.log(`hook ${isHookInstalled() ? 'installed' : 'not installed'} (${claudeSettingsPath()})`);
  });

// Cursor sessionStart hook: reads the hook input on stdin, prints the lessons
// for the workspace as JSON. Must never fail or print anything else.
program
  .command('cursor-context', { hidden: true })
  .option('--include-pending', 'also include recommendations not reviewed yet')
  .action(async (opts: { includePending?: boolean }) => {
    let input = '';
    try {
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) input += chunk;
    } catch { /* no stdin */ }
    let out = '{}';
    try {
      const store = openStore();
      try { out = sessionStartOutput(store, input, Boolean(opts.includePending)); } finally { store.close(); }
    } catch { /* keep the session working */ }
    console.log(out);
  });

// MCP server (stdio) the Cursor agent calls for the journal: lessons, triage,
// approve/reject, rule snippets. Installed by `hook install --agent cursor`.
program
  .command('mcp', { hidden: true })
  .description('Run the Inner Thoughts MCP server on stdio')
  .action(() => serveMcp(openStore()));

program
  .command('integrations')
  .description('Show or change which coding agents sessions are imported from: [list | enable <agent> | disable <agent>]')
  .argument('[action]', 'list | enable | disable', 'list')
  .argument('[agent]', INTEGRATIONS.map((i) => i.id).join(' | '))
  .action(async (action: string, agent?: string) => {
    const cfg = loadConfig();
    if (action === 'enable' || action === 'disable') {
      const info = INTEGRATIONS.find((i) => i.id === agent);
      if (!info) {
        console.error(`unknown agent "${agent ?? ''}"; choose one of: ${INTEGRATIONS.map((i) => i.id).join(', ')}`);
        process.exitCode = 1;
        return;
      }
      if (action === 'enable' && !info.available) {
        console.error(`${info.name} is not supported yet`);
        process.exitCode = 1;
        return;
      }
      cfg.integrations[info.id as AgentId] = action === 'enable';
      saveConfig(cfg);
    } else if (action !== 'list') {
      console.error('usage: integrations [list | enable <agent> | disable <agent>]');
      process.exitCode = 1;
      return;
    }
    const store = openStore();
    for (const st of await integrationStatuses(store, cfg)) {
      const state = !st.available ? 'coming soon' : st.enabled ? 'on' : 'off';
      const found = st.available ? (st.detected ? 'found on this machine' : 'not found on this machine') : '';
      console.log(`${st.name.padEnd(12)} ${state.padEnd(12)} ${found}${st.sessions ? ` · ${st.sessions} sessions imported` : ''}`);
      if (st.readiness && st.readiness.state !== 'ready' && st.readiness.state !== 'unknown') console.log(`             ! ${st.readiness.message} Run: ${st.readiness.fix}`);
    }
    store.close();
  });

program
  .command('reflect')
  .description('Print the weekly reflection built from stored observations')
  .option('--weeks-ago <n>', 'which week (0 = current)', '0')
  .action((opts: { weeksAgo: string }) => {
    const store = openStore();
    console.log(weeklyReflection(store, Number(opts.weeksAgo)).text);
    store.close();
  });

program
  .command('translate-titles')
  .description('Rewrite session titles that are not in English (titles come from the agent, in the language of the conversation)')
  .option('--dry-run', 'print the changes without saving')
  .action(async (opts: { dryRun?: boolean }) => {
    const store = openStore();
    const cfg = loadConfig();
    if (!cfg.consent.externalAnalysis) {
      console.error('analysis consent is off; titles are sent to the model like any other digest');
      store.close();
      process.exitCode = 1;
      return;
    }
    const rows = store.db.prepare(`SELECT id, title, agent FROM sessions WHERE title IS NOT NULL ORDER BY started_at`).all() as Array<{ id: string; title: string; agent: string }>;
    const update = store.db.prepare(`UPDATE sessions SET title = ? WHERE id = ?`);
    let changed = 0;
    let cost: number | null = 0;
    for (const agent of new Set(rows.map((row) => row.agent))) {
      const runner = createRunner({ agent, logDir: path.join(defaultDataDir(), 'outbound') });
      const providerRows = rows.filter((row) => row.agent === agent);
      for (let i = 0; i < providerRows.length; i += 50) {
        const batch = providerRows.slice(i, i + 50);
        const res = await runner.complete({
          system: 'You translate short titles of coding sessions into plain English. Keep file names, commands, product and repository names exactly as they are. Respond with JSON matching the schema.',
          user: `Return "titles": one object per input, in the same order, with "id" and "title". For titles already in English, return the title unchanged.\n\n${JSON.stringify(batch)}`,
          schema: { type: 'object', required: ['titles'], properties: { titles: { type: 'array', items: { type: 'object', required: ['id', 'title'], properties: { id: { type: 'string' }, title: { type: 'string' } } } } } },
        });
        cost = cost === null || res.costUsd === null ? null : cost + res.costUsd;
        const out = (res.json as { titles: Array<{ id: string; title: string }> }).titles ?? [];
        const byId = new Map(batch.map((r) => [r.id, r.title]));
        for (const t of out) {
          const before = byId.get(t.id);
          if (before === undefined || !t.title.trim() || t.title === before) continue;
          console.log(`${t.id.slice(0, 8)}  ${before}  →  ${t.title}`);
          if (!opts.dryRun) update.run(t.title, t.id);
          changed++;
        }
      }
    }
    console.log(`${changed} titles ${opts.dryRun ? 'would change' : 'changed'} (${cost === null ? 'cost not reported by provider' : `$${cost.toFixed(3)}`})`);
    store.close();
  });

program
  .command('config')
  .description('Show or change settings (consent on|off, exclude <path>)')
  .argument('[key]')
  .argument('[value]')
  .action((key?: string, value?: string) => {
    const cfg = loadConfig();
    if (!key) {
      console.log(`${configPath()}\n${JSON.stringify(cfg, null, 2)}`);
      return;
    }
    if (key === 'consent' && (value === 'on' || value === 'off')) cfg.consent.externalAnalysis = value === 'on';
    else if (key === 'exclude' && value) cfg.excludedRepositories = [...new Set([...cfg.excludedRepositories, value])];
    else if (key === 'unexclude' && value) cfg.excludedRepositories = cfg.excludedRepositories.filter((p) => p !== value);
    else {
      console.error('usage: config [consent on|off | exclude <path> | unexclude <path>]');
      process.exitCode = 1;
      return;
    }
    saveConfig(cfg);
    console.log(JSON.stringify(cfg, null, 2));
  });

// Read by the Claude Code mod (packages/claude-mod) on every session start:
// the lessons to inject for the repository the session runs in.
program
  .command('lessons')
  .description('Print the lessons (approved recommendations) for a repository')
  .option('--repo <path>', 'repository path (default: current directory)')
  .option('--include-pending', 'also include recommendations not reviewed yet')
  .option('--limit <n>', 'maximum number of lessons', '20')
  .option('--json', 'machine-readable output')
  .action((opts: { repo?: string; includePending?: boolean; limit: string; json?: boolean }) => {
    const store = openStore();
    try {
      const repository = path.resolve(opts.repo ?? process.cwd());
      const lessons = store.listLessons({ repository, includePending: Boolean(opts.includePending), limit: Number(opts.limit) || 20 });
      if (opts.json) {
        console.log(JSON.stringify({ repository, lessons }));
        return;
      }
      if (lessons.length === 0) {
        console.log(`No lessons for ${repository}. Approve recommendations in the journal UI (inner-thoughts open)${opts.includePending ? '' : ' or pass --include-pending'}.`);
        return;
      }
      for (const l of lessons) {
        console.log(`[${l.assetType}] ${l.approval === 'approved' ? '' : '(pending) '}${l.proposedAction}\n    lesson: ${l.learning}\n    from session ${l.sessionId.slice(0, 8)} · ${l.startedAt.slice(0, 10)}${l.title ? ` · ${l.title}` : ''}\n`);
      }
    } finally {
      store.close();
    }
  });

// Read by the Claude Code mod for the /inner pane: what the developer should
// look at now (recommendations to review), how the week is going, and the
// latest journal entries. `--scope all` ignores the repository filter.
program
  .command('overview')
  .description('Print an overview of the journal: recommendations to review, the week, recent sessions')
  .option('--repo <path>', 'repository path (default: current directory)')
  .option('--scope <repo|all>', 'only this repository, or every repository', 'repo')
  .option('--weeks <n>', 'how many weeks of friction counts', '8')
  .option('--json', 'machine-readable output')
  .action((opts: { repo?: string; scope: string; weeks: string; json?: boolean }) => {
    const store = openStore();
    try {
      const repository = path.resolve(opts.repo ?? process.cwd());
      const all = opts.scope === 'all';
      const overview = buildOverview(store, { repository, scope: all ? 'all' : 'repo', weeks: Number(opts.weeks) || 8 });
      const { pending } = overview;
      if (opts.json) {
        console.log(JSON.stringify(overview));
        return;
      }
      console.log(`${all ? 'All repositories' : repository}: ${overview.totals.sessions} sessions, ${overview.lessonsInPlay} lessons in play, ${pending.length} recommendation(s) to review.\n`);
      for (const r of pending) console.log(`  [${r.assetType}] ${r.proposedAction}\n      from ${r.title ?? r.sessionId.slice(0, 8)} · ${r.startedAt.slice(0, 10)} · review with: inner-thoughts review ${r.id.slice(0, 8)} approve|reject`);
      console.log(`\n${overview.week.text}`);
    } finally {
      store.close();
    }
  });

// The developer's verdict on a recommendation, from the /inner pane or the shell.
program
  .command('review')
  .description('Approve or reject a recommendation: review <id or prefix> approve|reject|pending')
  .argument('<id>', 'recommendation id (or unique prefix)')
  .argument('<verdict>', 'approve | reject | pending')
  .option('--json', 'machine-readable output')
  .action((prefix: string, verdict: string, opts: { json?: boolean }) => {
    const approval = verdict === 'approve' ? 'approved' : verdict === 'reject' ? 'rejected' : verdict === 'pending' ? 'pending' : null;
    if (!approval) {
      console.error('review: verdict must be approve | reject | pending');
      process.exitCode = 1;
      return;
    }
    const store = openStore();
    try {
      const matches = store.listRecommendations().filter((r) => r.id.startsWith(prefix));
      if (matches.length !== 1) {
        console.error(matches.length === 0 ? `review: no recommendation ${prefix}` : `review: ${prefix} matches ${matches.length} recommendations`);
        process.exitCode = 1;
        return;
      }
      const rec = store.updateRecommendation(matches[0].id, { approval });
      if (opts.json) console.log(JSON.stringify({ id: rec?.id, approval: rec?.approval }));
      else console.log(`${approval}: ${rec?.proposedAction}`);
    } finally {
      store.close();
    }
  });

// The text an approved recommendation turns into (a CLAUDE.md rule, a skill,
// a checklist...). The /inner-lessons pane copies it to the clipboard.
program
  .command('asset')
  .description('Print the file snippet an approved recommendation turns into')
  .argument('<id>', 'recommendation id (or unique prefix)')
  .option('--json', 'machine-readable output')
  .action((prefix: string, opts: { json?: boolean }) => {
    const store = openStore();
    try {
      const matches = store.listRecommendations().filter((r) => r.id.startsWith(prefix));
      if (matches.length !== 1) {
        console.error(matches.length === 0 ? `asset: no recommendation ${prefix}` : `asset: ${prefix} matches ${matches.length} recommendations`);
        process.exitCode = 1;
        return;
      }
      const rec = matches[0];
      const journal = store.getJournal(rec.sessionId);
      const session = store.getSession(rec.sessionId);
      if (!journal || !session) {
        console.error('asset: the recommendation has no journal entry');
        process.exitCode = 1;
        return;
      }
      const asset = renderAsset(rec, journal.entry, session);
      if (opts.json) console.log(JSON.stringify({ id: rec.id, ...asset }));
      else console.log(`# ${asset.filename}\n\n${asset.text}`);
    } finally {
      store.close();
    }
  });

// What came of a recommendation after it was approved.
program
  .command('feedback')
  .description('Record what came of a recommendation: feedback <id or prefix> useful|incorrect|completed|none')
  .argument('<id>', 'recommendation id (or unique prefix)')
  .argument('<value>', 'useful | incorrect | completed | none')
  .option('--json', 'machine-readable output')
  .action((prefix: string, value: string, opts: { json?: boolean }) => {
    if (!['useful', 'incorrect', 'completed', 'none'].includes(value)) {
      console.error('feedback: value must be useful | incorrect | completed | none');
      process.exitCode = 1;
      return;
    }
    const store = openStore();
    try {
      const matches = store.listRecommendations().filter((r) => r.id.startsWith(prefix));
      if (matches.length !== 1) {
        console.error(matches.length === 0 ? `feedback: no recommendation ${prefix}` : `feedback: ${prefix} matches ${matches.length} recommendations`);
        process.exitCode = 1;
        return;
      }
      const rec = store.updateRecommendation(matches[0].id, { feedback: value === 'none' ? null : (value as 'useful' | 'incorrect' | 'completed') });
      if (opts.json) console.log(JSON.stringify({ id: rec?.id, feedback: rec?.feedback }));
      else console.log(`${value}: ${rec?.proposedAction}`);
    } finally {
      store.close();
    }
  });

// Records the developer's verdict on a /inner-compare run (stdin JSON). A vote
// for the answer that used the lessons marks those recommendations useful.
program
  .command('compare-vote', { hidden: true })
  .description('Record which answer of a comparison the developer preferred (JSON on stdin)')
  .action(async () => {
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    const vote = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
      winner?: 'baseline' | 'lessons' | 'same';
      lessonIds?: string[];
      prompt?: string;
      repository?: string;
      model?: string;
      usage?: unknown;
    };
    if (!vote.winner || !['baseline', 'lessons', 'same'].includes(vote.winner)) {
      console.error('compare-vote: winner must be baseline | lessons | same');
      process.exitCode = 1;
      return;
    }
    const dir = defaultDataDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'compare-votes.jsonl'), JSON.stringify({ ...vote, at: new Date().toISOString() }) + '\n');
    let marked = 0;
    if (vote.winner === 'lessons' && vote.lessonIds?.length) {
      const store = openStore();
      try {
        const current = new Map(store.listRecommendations().map((r) => [r.id, r.feedback]));
        for (const id of vote.lessonIds) {
          if (current.has(id) && current.get(id) === null) {
            store.updateRecommendation(id, { feedback: 'useful' });
            marked++;
          }
        }
      } finally {
        store.close();
      }
    }
    console.log(JSON.stringify({ recorded: true, marked }));
  });

program.parse();
