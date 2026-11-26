#!/usr/bin/env node
import { Command, Option } from 'commander';
import * as path from 'node:path';
import { openStore, defaultDataDir, loadConfig, saveConfig, configPath } from '@inner-thoughts/store';
import { analyzeSession, createRunner, renderAsset, renderJournal, compareLessons } from '@inner-thoughts/analysis';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { startServer } from '@inner-thoughts/server';
import * as readline from 'node:readline/promises';
import * as fs from 'node:fs';
import { ingest } from './ingest.js';
import { claudeSettingsPath, hookEntry, installHook, isHookInstalled, uninstallHook } from './hooks.js';
import { buildOverview, weeklyReflection } from '@inner-thoughts/server';
import { captureCodexTurn, codexNotifyConfig } from './codex.js';
import { codexHookEntries, codexHooksPath, codexHooksInstalled, installCodexHooks, uninstallCodexHooks } from './codex-hooks.js';
import { backgroundCommand, hookLog, lessonContext } from './hook-runtime.js';

// Dev: packages/cli/src → packages/web/dist. Packed: dist/ → web/ next to it.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = [path.resolve(HERE, '../../web/dist'), path.resolve(HERE, '../web')].find((p) => fs.existsSync(p)) ?? path.resolve(HERE, '../web');

// package.json sits one level up both from src/ (dev) and from dist/ (packed).
const VERSION = (JSON.parse(fs.readFileSync(path.resolve(HERE, '../package.json'), 'utf8')) as { version: string }).version;

const program = new Command()
  .name('inner-thoughts')
  .description('Engineering journal built from your coding-agent sessions. Local only.')
  .version(VERSION);

program.command('codex-setup')
  .description('Print Codex lifecycle hooks, legacy notify configuration and skill location')
  .action(() => {
    const skill = [path.resolve(HERE, '../../codex-mod/skills/inner-thoughts'), path.resolve(HERE, '../skills/inner-thoughts')].find((p) => fs.existsSync(p));
    console.log(`Install lifecycle hooks with: inner-thoughts hook install --agent codex\nTarget: ${codexHooksPath()}\n${JSON.stringify({ hooks: codexHookEntries() }, null, 2)}\n\nReview and trust the installed hooks in Codex with /hooks.\nFor older Codex versions without lifecycle hooks, use this top-level config.toml entry instead:\n${codexNotifyConfig()}\nPreserve any existing notifier; do not enable both capture mechanisms.\nAnalysis uses existing consent and runs in the background.\n\nSkill to copy or symlink into your repository's .agents/skills/inner-thoughts:\n${skill ?? 'See packages/codex-mod/skills/inner-thoughts in the source repository.'}`);
  });

program.command('codex-notify')
  .description('Capture a Codex agent-turn-complete notification')
  .argument('<notification>', 'JSON argument supplied by Codex notify')
  .option('--codex-home <path>', 'Codex data directory')
  .action((input: string, opts: { codexHome?: string }) => {
    if (process.env.INNER_THOUGHTS_HOOK_ACTIVE) return;
    const store = openStore();
    try {
      const result = captureCodexTurn(store, loadConfig(), input, { codexHome: opts.codexHome, log: hookLog });
      if (result?.queued) backgroundCommand(['work']);
    }
    finally { store.close(); }
  });

program.command('codex-hook', { hidden: true })
  .description('Handle Codex lifecycle hook JSON on stdin')
  .action(async () => {
    if (process.env.INNER_THOUGHTS_HOOK_ACTIVE) return;
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(input); } catch { return; }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    const event = payload.hook_event_name;
    if (event === 'SessionStart' || event === 'UserPromptSubmit') {
      const store = openStore();
      try { console.log(JSON.stringify(lessonContext(store, loadConfig(), payload))); }
      finally { store.close(); }
    } else if ((event === 'Stop' || event === 'SessionEnd') && typeof payload.session_id === 'string' && payload.session_id.trim()) {
      // SessionEnd has a three-second limit. Capture and analysis run outside
      // the hook process; pass only the validated ID, never prompt contents.
      backgroundCommand(['hook-capture', '--agent', 'codex', '--session', payload.session_id, ...(event === 'SessionEnd' ? ['--analyze'] : [])]);
    }
  });

program.command('hook-capture', { hidden: true })
  .addOption(new Option('--agent <agent>').choices(['codex', 'claude-code']).makeOptionMandatory())
  .requiredOption('--session <id>')
  .option('--analyze', 'queue analysis with existing consent')
  .action((opts: { agent: 'codex' | 'claude-code'; session: string; analyze?: boolean }) => {
    const store = openStore();
    try {
      const cfg = loadConfig();
      const result = ingest(store, { agent: opts.agent, sessionId: opts.session,
        excludedRepositories: cfg.excludedRepositories, autoAnalyzeDays: opts.analyze && cfg.consent.externalAnalysis ? 365 : undefined, log: hookLog });
      hookLog(`${opts.agent} ${opts.session}: imported ${result.ingested}, queued ${result.queued}`);
      if (result.queued) backgroundCommand(['work']);
    } finally { store.close(); }
  });

program.command('compare')
  .description('Draft answers with and without approved lessons (two model calls; requires analysis consent)')
  .argument('<prompt>')
  .addOption(new Option('--agent <agent>', 'provider CLI').choices(['codex', 'claude-code']).default('codex'))
  .option('--repo <path>', 'repository for approved lessons')
  .option('--json', 'machine-readable comparison, including lesson IDs for compare-vote')
  .action(async (prompt: string, opts: { agent: string; repo?: string; json?: boolean }) => {
    const cfg = loadConfig();
    if (!cfg.consent.externalAnalysis) throw new Error('Analysis consent is off. Enable it in Settings or with config consent on.');
    const store = openStore();
    try {
      const repository = path.resolve(opts.repo ?? process.cwd());
      const lessons = store.listLessons({ repository, includePending: false, limit: 20 });
      if (!lessons.length) throw new Error('No approved lessons for this repository. Review recommendations first.');
      const runner = createRunner({ agent: opts.agent, logDir: path.join(defaultDataDir(), 'outbound'), claudeModel: cfg.claudeModel });
      const result = { ...await compareLessons(runner, prompt, lessons), repository };
      if (opts.json) console.log(JSON.stringify(result));
      else console.log(`A — baseline\n${result.baseline}\n\nB — with lessons\n${result.withLessons}\n\nBoth are drafts without repository inspection. No vote has been recorded.`);
    } finally { store.close(); }
  });

program
  .command('ingest')
  .description('Import new or changed Claude Code and Codex sessions into the local store')
  .addOption(new Option('--agent <agent>', 'session source (default: both; --base-dir selects Claude)').choices(['claude-code', 'codex', 'all']))
  .option('--session <id>', 'only this session id')
  .option('--base-dir <dir>', 'Claude projects directory (default: ~/.claude/projects)')
  .option('--codex-home <dir>', 'Codex home containing sessions/ and archived_sessions/ (default: CODEX_HOME or ~/.codex)')
  .option('--exclude <path...>', 'repository paths to skip')
  .option('-q, --quiet', 'no per-session output')
  .option('--no-analyze', 'do not queue recent sessions for analysis')
  .action((opts: { agent?: 'claude-code' | 'codex' | 'all'; session?: string; baseDir?: string; codexHome?: string; exclude?: string[]; quiet?: boolean; analyze: boolean }) => {
    const store = openStore();
    const cfg = loadConfig();
    try {
      const r = ingest(store, {
        agent: opts.agent,
        sessionId: opts.session,
        baseDir: opts.baseDir,
        codexHome: opts.codexHome,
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
            (s.tokenUsageKnown ? fmt(s.tokensIn) : '?').padStart(7),
            (s.tokenUsageKnown ? fmt(s.tokensOut) : '?').padStart(8),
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
      const runner = useLlm ? createRunner({ agent: match[0].agent, logDir: path.join(defaultDataDir(), 'outbound'), claudeModel: cfg.claudeModel }) : null;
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
      const r = ingest(store, { excludedRepositories: cfg.excludedRepositories, autoAnalyzeDays: cfg.autoAnalyzeDays });
      console.log(`ingest: ${r.ingested} new/changed, ${r.skipped} unchanged, ${r.queued} queued for analysis`);
    }
    const { url } = startServer({ store, webDist: WEB_DIST, port: Number(opts.port), log: (m) => console.log(`· ${m}`) });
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
  .description('Set up the local store, agent hooks and analysis consent')
  .addOption(new Option('--agent <agent>', 'hooks and session sources to set up').choices(['claude-code', 'codex', 'all']).default('all'))
  .option('-y, --yes', 'accept defaults without asking (hook on, consent unchanged)')
  .option('--consent <on|off>', 'set analysis consent without asking')
  .option('--no-hook', 'do not install agent hooks')
  .action(async (opts: { yes?: boolean; consent?: string; hook: boolean; agent: 'claude-code' | 'codex' | 'all' }) => {
    const dir = defaultDataDir();
    const store = openStore();
    const cfg = loadConfig();
    console.log(`Data directory: ${dir} (local SQLite, nothing leaves this machine unless you consent below)`);

    if (opts.hook && opts.agent !== 'codex') {
      const entry = hookEntry();
      console.log(`\nClaude Code hook to add to ${claudeSettingsPath()} under hooks.SessionEnd:\n${JSON.stringify(entry, null, 2)}`);
      if (isHookInstalled()) console.log('(already installed; it will be refreshed)');
      const ok = opts.yes || (await ask('Install this hook?', true));
      if (ok) {
        const { path: p } = installHook();
        console.log(`hook installed in ${p} (backup: ${p}.bak-inner-thoughts)`);
      } else console.log('hook skipped; run `inner-thoughts init` again later or use `inner-thoughts open` to import manually');
    }

    if (opts.hook && opts.agent !== 'claude-code') {
      console.log(`\nCodex hooks to add to ${codexHooksPath()}:\n${JSON.stringify({ hooks: codexHookEntries() }, null, 2)}`);
      if (opts.yes || await ask('Install these Codex hooks?', true)) {
        console.log(`hooks installed in ${installCodexHooks()} (existing hooks preserved; backup kept). Review and trust them in Codex with /hooks.`);
      }
    }

    if (opts.consent === 'on' || opts.consent === 'off') cfg.consent.externalAnalysis = opts.consent === 'on';
    else if (!opts.yes) {
      console.log(`\nJournal entries need a model. With consent, redacted session digests use the source provider's CLI login (Claude model: ${cfg.claudeModel}; Codex: CLI-configured model). Subscription logins use your plan's limits; API-key logins follow the provider's API billing. Inner Thoughts does not charge a separate analysis fee. Everything sent is logged in ${path.join(dir, 'outbound')}.`);
      cfg.consent.externalAnalysis = await ask('Enable analysis?', cfg.consent.externalAnalysis);
    }
    saveConfig(cfg);
    console.log(`analysis consent: ${cfg.consent.externalAnalysis ? 'on' : 'off'}`);

    const r = ingest(store, { agent: opts.agent, excludedRepositories: cfg.excludedRepositories, autoAnalyzeDays: cfg.autoAnalyzeDays });
    console.log(`imported ${r.ingested} sessions (${r.queued} recent ones queued for analysis, ${r.redactions} redactions)`);
    store.close();
    console.log('\nNext: `inner-thoughts open` to browse the journal.');
  });

program
  .command('session-end', { hidden: true })
  .description('Claude Code SessionEnd hook: import the finished session and analyze it in the background')
  .action(async () => {
    if (process.env.INNER_THOUGHTS_HOOK_ACTIVE) return; // our own claude -p runs end sessions too
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    let payload: { session_id?: string; transcript_path?: string } = {};
    try {
      payload = JSON.parse(input) as typeof payload;
    } catch {
      return;
    }
    if (payload && typeof payload.session_id === 'string' && payload.session_id.trim())
      backgroundCommand(['hook-capture', '--agent', 'claude-code', '--session', payload.session_id, '--analyze']);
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
        const runner = createRunner({ agent: session.agent, logDir: path.join(defaultDataDir(), 'outbound'), claudeModel: cfg.claudeModel });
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
  .description('Manage agent hooks: status | install | uninstall')
  .addOption(new Option('--agent <agent>', 'agent hooks to manage').choices(['claude-code', 'codex', 'all']).default('claude-code'))
  .argument('[action]', 'status | install | uninstall', 'status')
  .action((action: string, opts: { agent: string }) => {
    if (!['status', 'install', 'uninstall'].includes(action)) throw new Error('hook: action must be status, install, or uninstall');
    if (opts.agent !== 'claude-code') {
      if (action === 'install') console.log(`installed in ${installCodexHooks()}; review and trust in Codex with /hooks`);
      else if (action === 'uninstall') { uninstallCodexHooks(); console.log('Codex hooks removed'); }
      else console.log(`Codex hooks ${codexHooksInstalled() ? 'installed' : 'not fully installed'} (${codexHooksPath()}); Codex /hooks shows trust status`);
    }
    if (opts.agent === 'codex') return;
    if (action === 'install') {
      const { path: p } = installHook();
      console.log(`installed in ${p}`);
    } else if (action === 'uninstall') {
      uninstallHook();
      console.log('removed');
    } else console.log(`hook ${isHookInstalled() ? 'installed' : 'not installed'} (${claudeSettingsPath()})`);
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
      const runner = createRunner({ agent, logDir: path.join(defaultDataDir(), 'outbound'), claudeModel: cfg.claudeModel });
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

program.parseAsync().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
