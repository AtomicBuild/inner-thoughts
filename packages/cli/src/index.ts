#!/usr/bin/env node
import { Command, Option } from 'commander';
import * as path from 'node:path';
import { ConfigError, openStore, defaultDataDir, loadConfig, saveConfig, setConsent, configPath, type Config } from '@inner-thoughts/store';
import { analyzeSession, compareLessons, createRunner, estimateBackfill, queueBackfill, renderAsset, renderJournal, type BackfillEstimate } from '@inner-thoughts/analysis';
import { fileURLToPath } from 'node:url';
import { exec, spawn } from 'node:child_process';
import { startServer, recoverAnalysisJobs, runAnalysisJob } from '@inner-thoughts/server';
import * as readline from 'node:readline/promises';
import * as fs from 'node:fs';
import { ingest } from './ingest.js';
import { brokenHookEntries, claudeSettingsPath, HOOK_FLAG, hookEntry, installHook, isHookInstalled, SettingsError, uninstallHook } from './hooks.js';
import { buildOverview, weeklyReflection } from '@inner-thoughts/server';
import { installCodexSkill } from './codex-skill.js';
import { captureCodexTurn, codexNotifyConfig } from './codex.js';
import { brokenCodexHookEntries, codexHookEntries, codexHooksPath, codexHooksInstalled, installCodexHooks, uninstallCodexHooks } from './codex-hooks.js';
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
  .option('--install-skill', 'install the bundled skill in the target repository')
  .option('--repo <path>', 'target repository (default: current directory)')
  .action((opts: { installSkill?: boolean; repo?: string }) => {
    const skill = [path.resolve(HERE, '../../codex-mod/skills/inner-thoughts'), path.resolve(HERE, '../skills/inner-thoughts')].find((p) => fs.existsSync(p));
    if (opts.installSkill) {
      if (!skill) throw new Error('Bundled Codex skill not found. Rebuild or reinstall Inner Thoughts.');
      console.log(`Skill installed: ${installCodexSkill(skill, opts.repo ?? process.cwd())}`);
    }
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
        excludedRepositories: cfg.excludedRepositories, analyzeSince: cfg.analyzeSince, sessionEnded: opts.analyze, autoAnalyzeDays: opts.analyze && cfg.consent.externalAnalysis ? 365 : undefined, log: hookLog });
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
        ...(opts.analyze ? autoQueue(cfg) : { analyzeSince: cfg.analyzeSince }),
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
      const existing = store.getJournal(id);
      if (existing && (existing.entry.editedByUser || existing.recommendations.some((r) => r.approval !== 'pending'))) {
        console.error('· redoing an entry you edited or reviewed: your text edits are kept, and approvals carry over to recommendations with the same action');
      }
      const useLlm = cfg.consent.externalAnalysis && !opts.signalsOnly;
      const runner = useLlm ? createRunner({ agent: match[0].agent, logDir: path.join(defaultDataDir(), 'outbound'), claudeModel: cfg.claudeModel }) : null;
      if (!useLlm) console.error(`${opts.signalsOnly ? 'signals only' : 'external analysis is off (run `inner-thoughts config consent on`)'}: computing signals, nothing is stored`);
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
  .action(async (opts: { port: string; browser: boolean; ingest: boolean }) => {
    const store = openStore();
    const cfg = loadConfig();
    if (opts.ingest) {
      const r = ingest(store, { excludedRepositories: cfg.excludedRepositories, ...autoQueue(cfg), log: (m) => console.error(`· ${m}`), logFailuresOnly: true });
      console.log(`ingest: ${r.ingested} new/changed, ${r.skipped} unchanged, ${r.queued} queued for analysis${r.failed ? `, ${r.failed} failed (see above)` : ''}`);
    }
    let server;
    try {
      server = await startServer({ store, webDist: WEB_DIST, port: Number(opts.port), log: (m) => console.log(`· ${m}`) });
    } catch (e) {
      console.error(`inner-thoughts open: ${(e as Error).message}`);
      store.close();
      process.exitCode = 1;
      return;
    }
    const { url, close } = server;
    // Ctrl+C: a job in progress goes back to the queue instead of staying 'running'.
    process.once('SIGINT', () => {
      close();
      store.close();
      process.exit(130);
    });
    console.log(`Inner Thoughts at ${url}  (Ctrl+C to stop)`);
    if (!cfg.consent.externalAnalysis) console.log('analysis is off: enable it in Settings or with `inner-thoughts config consent on`');
    if (opts.browser) exec(`${process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open'} ${url}`);
  });

// What ingest may queue on its own: nothing without consent (a queue filled
// while analysis was off would run all at once when it is turned on), and
// only sessions that ended after analyzeSince.
function autoQueue(cfg: Config, days = cfg.autoAnalyzeDays): { autoAnalyzeDays?: number; analyzeSince: string | null } {
  return cfg.consent.externalAnalysis ? { autoAnalyzeDays: days, analyzeSince: cfg.analyzeSince } : { analyzeSince: cfg.analyzeSince };
}

const isInteractive = () => Boolean(process.stdin.isTTY);

// Ctrl+C or Ctrl+D at a prompt ends the command without a stack trace.
class PromptAborted extends Error {}

async function question(rl: readline.Interface, text: string): Promise<string> {
  try {
    return await rl.question(text);
  } catch (e) {
    if ((e as { code?: string }).code === 'ABORT_ERR') throw new PromptAborted();
    throw e;
  }
}

// Only call when isInteractive(): without a terminal there is nobody to answer.
async function ask(text: string, def: boolean): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const a = (await question(rl, `${text} ${def ? '[Y/n]' : '[y/N]'} `)).trim().toLowerCase();
    return a === '' ? def : a === 'y' || a === 'yes';
  } finally { rl.close(); }
}

async function choose(text: string, choices: number[], def: number): Promise<number> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const a = (await question(rl, `${text} [${def}] `)).trim();
      if (a === '') return def;
      if (choices.includes(Number(a))) return Number(a);
      console.log(`choose one of: ${choices.join(', ')}`);
    }
  } finally { rl.close(); }
}

const usd = (n: number) => `US$ ${n < 0.01 ? n.toFixed(3) : n.toFixed(2)}`;
const pct = (n: number | null) => n === null ? null : n < 0.1 ? '<0.1%' : `${n.toFixed(1)}%`;

// Each line leads with the share of the developer's own usage (plan limits are
// not published), with the API-price cost as the fallback and for reference.
function printBackfill(e: BackfillEstimate): void {
  console.log('\nAnalyze past sessions now? Analysis runs through your Claude Code login and counts toward the same plan limits.');
  console.log('Percentages compare it with what you used in Claude Code in the same period.');
  const each = pct(e.perSessionSharePct);
  console.log(`   0) Real time only: each new session as it ends (${each ? `~${each} of an average session, ` : ''}~${usd(e.perSessionUsd)} each)`);
  for (const o of e.options) {
    const share = pct(o.sharePct);
    const codex = o.codexSessions ? ` + ${o.codexSessions} Codex (Codex plan, cost not reported)` : '';
    console.log(`  ${String(o.days).padStart(2)}) Last ${o.days} days: ${o.claudeSessions} sessions${codex}, ${share ? `~${share} of your usage in that period (~${usd(o.costUsd)})` : `~${usd(o.costUsd)}`}`);
  }
  console.log('A backfill runs all at once, so it uses one 5-hour window. Trivial and already analyzed sessions are skipped.');
}

program
  .command('init')
  .description('Set up the local store, agent hooks and analysis consent')
  .addOption(new Option('--agent <agent>', 'hooks and session sources to set up').choices(['claude-code', 'codex', 'all']).default('all'))
  .option('-y, --yes', 'accept defaults without asking (hook on, consent unchanged)')
  .option('--consent <on|off>', 'set analysis consent without asking')
  .option('--no-hook', 'do not install agent hooks')
  .option('--backfill <days>', 'past sessions to analyze now: 0 (real time only), 7, 14 or 30')
  .action(async (opts: { agent: string; yes?: boolean; consent?: string; hook: boolean; backfill?: string }) => {
    const dir = defaultDataDir();
    const cfg = loadConfig();
    // Check every flag before the first side effect.
    if (opts.consent !== undefined && opts.consent !== 'on' && opts.consent !== 'off') {
      console.error('--consent must be on or off');
      process.exitCode = 1;
      return;
    }
    const windows = [...new Set([7, 14, 30, cfg.autoAnalyzeDays])].filter((d) => d > 0).sort((a, b) => a - b);
    const backfill = opts.backfill === undefined ? undefined : Number(opts.backfill);
    if (backfill !== undefined && ![0, ...windows].includes(backfill)) {
      console.error(`--backfill must be one of: ${[0, ...windows].join(', ')}`);
      process.exitCode = 1;
      return;
    }

    const store = openStore();
    try {
      console.log(`Data directory: ${dir} (local SQLite, nothing leaves this machine unless you consent below)`);

      if (opts.hook && opts.agent !== 'codex') {
        const entry = hookEntry();
        console.log(`\nClaude Code hook to add to ${claudeSettingsPath()} under hooks.SessionEnd:\n${JSON.stringify(entry, null, 2)}`);
        if (isHookInstalled()) console.log('(already installed; it will be refreshed)');
        // Without a terminal nobody can approve the change, so it needs --yes.
        const ok = opts.yes || (isInteractive() ? await ask('Install this hook?', true) : false);
        if (ok) {
          try {
            const { path: p, backup } = installHook();
            console.log(`hook installed in ${p}${backup ? ` (backup of the original: ${backup})` : ''}`);
          } catch (e) {
            if (!(e instanceof SettingsError)) throw e;
            console.error(`hook not installed: ${e.message}`);
          }
        } else if (!isInteractive() && !opts.yes) {
          console.log('hook skipped (no terminal to confirm): run `inner-thoughts hook install` or `inner-thoughts init --yes`');
        } else console.log('hook skipped; run `inner-thoughts init` again later or use `inner-thoughts open` to import manually');
      }

      if (opts.hook && opts.agent !== 'claude-code') {
        console.log(`\nCodex hooks for ${codexHooksPath()}:\n${JSON.stringify(codexHookEntries(), null, 2)}`);
        if (opts.yes || (isInteractive() && await ask('Install Codex hooks?', true))) {
          console.log(`hook installed in ${installCodexHooks()}; review and trust it with /hooks in Codex`);
        } else console.log('Codex hooks skipped; run `inner-thoughts hook install --agent codex` later');
      }

      if (opts.consent === 'on' || opts.consent === 'off') setConsent(cfg, opts.consent === 'on');
      else if (!opts.yes && isInteractive()) {
        console.log(`\nJournal entries need a model. With consent, redacted session digests are sent through the session provider’s CLI login (Claude Code analysis uses the "${cfg.claudeModel}" model; set claudeModel in config.json). Everything sent is logged in ${path.join(dir, 'outbound')}.`);
        setConsent(cfg, await ask('Enable analysis?', cfg.consent.externalAnalysis));
      }
      saveConfig(cfg);
      console.log(`analysis consent: ${cfg.consent.externalAnalysis ? 'on' : 'off'}`);

      if (!cfg.consent.externalAnalysis) {
        // Without consent nothing is queued: turning analysis on later starts from
        // that moment, and `init --backfill` covers past sessions.
        const r = ingest(store, { agent: opts.agent as 'codex' | 'claude-code' | 'all', excludedRepositories: cfg.excludedRepositories, log: (m) => console.error(`· ${m}`), logFailuresOnly: true });
        console.log(`imported ${r.ingested} sessions (${r.redactions} redactions${r.failed ? `, ${r.failed} failed` : ''}); nothing is analyzed until you turn analysis on`);
      } else {
        const r = ingest(store, { agent: opts.agent as 'codex' | 'claude-code' | 'all', excludedRepositories: cfg.excludedRepositories, log: (m) => console.error(`· ${m}`), logFailuresOnly: true });
        console.log(`imported ${r.ingested} sessions (${r.redactions} redactions${r.failed ? `, ${r.failed} failed` : ''})`);
        // The answer below is the whole backfill: jobs queued earlier (an older
        // install, an `open` before this) are cancelled first, so the estimate
        // counts those sessions too and nothing runs that was not chosen.
        const cancelled = store.cancelPendingAnalyses();
        if (cancelled) console.log(`${cancelled} analyses queued earlier were cancelled; choose below what to analyze`);
        const estimate = estimateBackfill(store, { windows, claudeModel: cfg.claudeModel });
        let days = backfill;
        if (days === undefined) {
          if (opts.yes) days = cfg.autoAnalyzeDays;
          else if (isInteractive()) {
            printBackfill(estimate);
            days = await choose('Backfill', [0, ...windows], cfg.autoAnalyzeDays);
          } else {
            // A backfill spends usage; without a terminal it needs an explicit answer.
            days = 0;
            console.log(`no backfill queued (no terminal to confirm): pass --backfill ${windows.join('|')} to analyze past sessions`);
          }
        }
        // Nothing that ended before now is queued on its own afterwards.
        const option = estimate.options.find((o) => o.days === days);
        const queued = option ? queueBackfill(store, option) : 0;
        cfg.analyzeSince = new Date().toISOString();
        saveConfig(cfg);
        console.log(days === 0 ? 'real time only: new sessions are analyzed as they end' : `${queued} sessions from the last ${days} days queued for analysis`);
      }
      console.log('\nNext: `inner-thoughts open` to browse the journal.');
    } catch (e) {
      if (!(e instanceof PromptAborted)) throw e;
      console.log('\naborted');
      process.exitCode = 130;
    } finally {
      store.close();
    }
  });

program
  .command('session-end', { hidden: true })
  .description('Claude Code SessionEnd hook: import the finished session and analyze it in the background')
  // Marks the command in settings.json so `hook status|uninstall` can find it.
  .option(HOOK_FLAG, 'set by the installed hook')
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
    // Without a session id the import would take (and queue) every session.
    if (typeof payload.session_id !== 'string' || !payload.session_id) return;
    const logPath = path.join(defaultDataDir(), 'hook.log');
    const log = (m: string) => fs.appendFileSync(logPath, `${new Date().toISOString()} ${m}\n`);
    try {
      const store = openStore();
      const cfg = loadConfig();
      // The session has ended: analyze it even though its file just changed,
      // and again if it was analyzed while it was still running.
      const r = ingest(store, { agent: 'claude-code', sessionId: payload.session_id, excludedRepositories: cfg.excludedRepositories, ...autoQueue(cfg, 365), sessionEnded: true, log, logFailuresOnly: true });
      store.close();
      log(`session-end ${payload.session_id}: ingested ${r.ingested}, queued ${r.queued}`);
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
  .option('--retry-failed', 'queue failed analyses again before starting')
  .action(async (opts: { retryFailed?: boolean }) => {
    const store = openStore();
    const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
    let current: number | null = null;
    // Ctrl+C or a kill: the job in progress goes back to the queue.
    const interrupted = () => {
      if (current !== null) store.requeueJob(current);
      store.close();
      process.exit(130);
    };
    process.once('SIGINT', interrupted);
    process.once('SIGTERM', interrupted);
    try {
      if (!loadConfig().consent.externalAnalysis) {
        console.log('analysis consent is off; nothing to do');
        return;
      }
      if (opts.retryFailed) log(`requeued ${store.retryFailedJobs('analyze')} failed analysis job(s)`);
      const recovered = recoverAnalysisJobs(store);
      if (recovered) log(`requeued ${recovered} interrupted analysis job(s)`);
      let job;
      while ((job = store.nextJob('analyze'))) {
        current = job.id;
        const outcome = await runAnalysisJob(store, job, log);
        current = null;
        // A failure is usually a usage limit or a login problem: stop instead
        // of failing every remaining job. The next session end resumes.
        if (outcome === 'retry') {
          log('stopping: the remaining jobs stay queued and run at the next session end or `inner-thoughts work`');
          break;
        }
      }
    } finally {
      process.off('SIGINT', interrupted);
      process.off('SIGTERM', interrupted);
      store.close();
    }
  });

program
  .command('hook')
  .description('Manage agent hooks: status | install | uninstall')
  .addOption(new Option('--agent <agent>', 'agent hooks to manage').choices(['claude-code', 'codex', 'all']).default('claude-code'))
  .argument('[action]', 'status | install | uninstall', 'status')
  .action((action: string, opts: { agent: string }) => {
    try {
      if (!['install', 'uninstall', 'status'].includes(action)) throw new SettingsError('usage: hook status | install | uninstall');
      if (opts.agent !== 'claude-code') {
        if (action === 'install') console.log(`installed in ${installCodexHooks()}; review and trust it with /hooks in Codex`);
        else if (action === 'uninstall') { uninstallCodexHooks(); console.log(`removed Codex hooks from ${codexHooksPath()}`); }
        else {
          console.log(`Codex hooks ${codexHooksInstalled() ? 'installed' : 'not installed'} (${codexHooksPath()})`);
          for (const entry of brokenCodexHookEntries()) console.error(`warning: missing CLI ${entry}; run inner-thoughts hook install --agent codex`);
        }
        if (opts.agent === 'codex') return;
      }
      if (action === 'install') {
        const { path: p, backup } = installHook();
        console.log(`installed in ${p}${backup ? ` (backup of the original: ${backup})` : ''}`);
      } else if (action === 'uninstall') {
        const n = uninstallHook();
        console.log(n ? `removed ${n} hook entr${n === 1 ? 'y' : 'ies'} from ${claudeSettingsPath()}` : `no Inner Thoughts hook in ${claudeSettingsPath()}`);
      } else if (action === 'status') {
        console.log(`hook ${isHookInstalled() ? 'installed' : 'not installed'} (${claudeSettingsPath()})`);
        for (const p of brokenHookEntries()) console.error(`warning: the hook runs ${p}, which no longer exists; run \`inner-thoughts hook install\` again`);
      } else {
        console.error('usage: hook status | install | uninstall');
        process.exitCode = 1;
      }
    } catch (e) {
      if (!(e instanceof SettingsError)) throw e;
      console.error(`hook ${action}: ${e.message}`);
      process.exitCode = 1;
    }
  });

program
  .command('reflect')
  .description('Print the weekly reflection built from stored observations')
  .option('--weeks-ago <n>', 'which week (0 = current)', '0')
  .action((opts: { weeksAgo: string }) => {
    const store = openStore();
    try {
      console.log(weeklyReflection(store, Number(opts.weeksAgo)).text);
    } finally {
      store.close();
    }
  });

program
  .command('translate-titles')
  .description('Rewrite session titles that are not in English (titles come from the agent, in the language of the conversation)')
  .option('--dry-run', 'print the changes without saving')
  .action(async (opts: { dryRun?: boolean }) => {
    const cfg = loadConfig();
    if (!cfg.consent.externalAnalysis) {
      console.error('analysis consent is off; titles are sent to the model like any other digest');
      process.exitCode = 1;
      return;
    }
    const store = openStore();
    try {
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
    } finally {
      store.close();
    }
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
    if (key === 'consent' && (value === 'on' || value === 'off')) {
      const wasOn = cfg.consent.externalAnalysis;
      setConsent(cfg, value === 'on');
      if (value === 'on' && !wasOn) {
        const store = openStore();
        try { store.cancelPendingAnalyses(); } finally { store.close(); }
      }
      if (value === 'on' && !wasOn) console.error('analysis is on from now: new sessions are analyzed as they end. Past sessions: `inner-thoughts init --backfill 7|14|30`, or Analyze in the UI.');
    }
    else if (key === 'codex-include-pending' && (value === 'on' || value === 'off')) cfg.codexIncludePending = value === 'on';
    else if (key === 'exclude' && value) cfg.excludedRepositories = [...new Set([...cfg.excludedRepositories, value])];
    else if (key === 'unexclude' && value) cfg.excludedRepositories = cfg.excludedRepositories.filter((p) => p !== value);
    else {
      console.error('usage: config [consent on|off | codex-include-pending on|off | exclude <path> | unexclude <path>]');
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch (e) {
      console.error(`compare-vote: stdin is not valid JSON (${(e as Error).message})`);
      process.exitCode = 1;
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.error('compare-vote: stdin must be a JSON object');
      process.exitCode = 1;
      return;
    }
    const vote = parsed as {
      winner?: 'baseline' | 'lessons' | 'same';
      lessonIds?: string[];
      prompt?: string;
      repository?: string;
      model?: string;
      usage?: unknown;
    };
    if (vote.lessonIds !== undefined && (!Array.isArray(vote.lessonIds) || vote.lessonIds.some((id) => typeof id !== 'string'))) {
      console.error('compare-vote: lessonIds must be a list of ids');
      process.exitCode = 1;
      return;
    }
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

// A config.json that cannot be read stops every command with one line instead
// of a stack trace (and instead of being overwritten with the defaults).
program.parseAsync().catch((e: unknown) => {
  if (!(e instanceof ConfigError)) throw e;
  console.error(`inner-thoughts: ${e.message}`);
  process.exitCode = 1;
});
