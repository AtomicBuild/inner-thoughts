// Inner Thoughts inside Claude Code.
//
// 1. On session start, reads the lessons Inner Thoughts learned from this
//    repository's past sessions (`inner-thoughts lessons --json`) and adds them
//    to the system prompt of every turn. A band above the prompt says which
//    lessons are in play, so the developer sees Inner Thoughts working without
//    leaving the chat.
// 2. `/inner-compare <prompt>` answers the same prompt twice, with and without
//    the lessons, in a pane side by side. The developer votes; a vote for the
//    lessons side marks those recommendations as useful in the journal. The
//    picked answer can then be handed to the agent as a prompt, so the plan
//    is not copied by hand.
// 3. `/inner` opens the Learning Inbox pane: the recommendations waiting for a
//    verdict, three at a time (approve or reject right there), and one line on
//    the week. The developer never has to open the web UI for the day-to-day;
//    the UI stays for trends and full conversations.
//
// Nothing here writes into the repository. Token cost: the band and the
// injection cost nothing extra; /inner-compare is two tool-less completions.
import { atom, read, update } from 'claude-code';
import type { EngineInterface, PluginOptions, Register } from 'claude-code';

import type { Answer, Compare, Lesson, Lessons, Overview, PendingRecommendation } from '../types';

const PANE = 'inner-compare';
const LESSONS_PANE = 'inner-lessons';
const OVERVIEW_PANE = 'inner';
const INBOX_TITLE = 'Learning Inbox';
// The inbox shows this many recommendations until the developer expands it.
const FOCUS_COUNT = 3;
const WEB_URL = 'http://127.0.0.1:4747';
// session.start is awaited before the first prompt, so the reads it makes
// (lessons, overview) get a short timeout; the CLI answers in well under a
// second from a global install, a few seconds from source with tsx.
const STARTUP_TIMEOUT_MS = 15_000;
const SECTION_ID = 'inner-thoughts:lessons';

const lessonsAtom = atom({ plugin: 'inner-thoughts', key: 'lessons' } as const, null, { shape: 'lessons-1' });
const compareAtom = atom({ plugin: 'inner-thoughts', key: 'compare' } as const, null, { shape: 'compare-2' });
const isBandHidden = atom({ plugin: 'inner-thoughts', key: 'isBandHidden' } as const, false);
const overviewAtom = atom({ plugin: 'inner-thoughts', key: 'overview' } as const, null, { shape: 'overview-1' });
const scopeAtom = atom({ plugin: 'inner-thoughts', key: 'overviewScope' } as const, 'repo');
const expandedIdsAtom = atom({ plugin: 'inner-thoughts', key: 'expandedIds' } as const, [] as string[]);
const inboxExpandedAtom = atom({ plugin: 'inner-thoughts', key: 'isInboxExpanded' } as const, false);

// Same base for both answers of a comparison, so the lessons are the only
// difference between the two columns.
const COMPARE_SYSTEM =
  'You are a senior software engineer helping a developer in their repository. ' +
  'Answer in plain text (no markdown headings or tables; short paragraphs or simple dashes are fine). ' +
  'Be concrete and practical. Keep it under 250 words.';

type Engine = EngineInterface;

// ---------------------------------------------------------------- helpers

function short(id: string): string {
  return id.slice(0, 8);
}

function typeLabel(assetType: string): string {
  return assetType.replace(/_/g, ' ');
}

// One line per asset type, most frequent first: "personal guideline 11 · checklist 3".
function byType(items: Lesson[]): string {
  const counts = new Map<string, number>();
  for (const l of items) counts.set(l.assetType, (counts.get(l.assetType) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, n]) => `${typeLabel(t)} ${n}`)
    .join(' · ');
}

function summaryLine(items: Lesson[]): string {
  const sessions = new Set(items.map((l) => l.sessionId)).size;
  const pending = items.filter((l) => l.approval !== 'approved').length;
  return (
    `${items.length} lesson${items.length === 1 ? '' : 's'} from ${sessions} past session${sessions === 1 ? '' : 's'} ` +
    `applied to this conversation${pending ? ` (${pending} pending approval)` : ''}`
  );
}

function lessonsText(items: Lesson[]): string {
  const lines = items.map((l) => {
    const when = l.startedAt.slice(0, 10);
    const from = `session ${short(l.sessionId)}${l.title ? ` "${l.title}"` : ''}, ${when}`;
    return `- [${l.assetType}] ${l.proposedAction}\n  Why: ${l.learning}\n  (Inner Thoughts, ${from})`;
  });
  return [
    '# Lessons from this developer\'s past sessions (Inner Thoughts)',
    '',
    'Inner Thoughts analyzed this developer\'s earlier Claude Code sessions in this repository and extracted the lessons below. ' +
      'Apply them whenever they are relevant to the task. When one changes what you do or recommend, say so in one short line, ' +
      'for example "Applying an Inner Thoughts lesson from session 1b4ebdf5: ...". Do not list them when none applies.',
    '',
    ...lines,
  ].join('\n');
}

async function withToolPath($: Engine): Promise<Record<string, string>> {
  // Desktop hosts often start with a short PATH; add the usual Node managers.
  const home = (await $.env.get('HOME')) ?? '';
  const current = (await $.env.get('PATH')) ?? '/usr/bin:/bin';
  const extra = [`${home}/.volta/bin`, `${home}/.nvm/current/bin`, '/opt/homebrew/bin', '/usr/local/bin'];
  return { PATH: [...extra, current].join(':') };
}

type Cli = { argv: string[]; cwd: string };

async function isFile($: Engine, path: string): Promise<boolean> {
  try {
    return (await $.fs.stat(path)).kind === 'file';
  } catch {
    return false;
  }
}

// The Inner Thoughts checkout this mod is loaded from, when it is one:
// <root>/packages/claude-mod is the plugin's own directory and <root>/package.json
// names the workspace. Never the session's cwd: a project with a
// packages/cli/src/index.ts of its own would have its code run on session start.
async function sourceCheckout($: Engine): Promise<string | null> {
  let pluginRoot = '';
  try {
    pluginRoot = $.plugin.root;
  } catch {
    return null; // engine without $.plugin
  }
  const m = /^(.*)\/packages\/claude-mod\/?$/.exec(pluginRoot ?? '');
  if (!m?.[1]) return null;
  const root = m[1];
  try {
    const pkg = JSON.parse(String(await $.fs.read(`${root}/package.json`))) as { name?: unknown };
    return pkg.name === 'inner-thoughts-workspace' ? root : null;
  } catch {
    return null;
  }
}

// Where the CLI is, in order: the configured command; the Inner Thoughts
// checkout this mod is loaded from, run from source with its own tsx (its
// cwd, so its pinned Node and node_modules apply); else `inner-thoughts` on PATH.
async function cli($: Engine, sessionCwd: string, options: PluginOptions): Promise<Cli> {
  const configured = String(options.command ?? '').trim();
  if (configured) return { argv: configured.split(/\s+/), cwd: sessionCwd };
  const root = await sourceCheckout($);
  if (root) {
    const source = `${root}/packages/cli/src/index.ts`;
    const tsx = `${root}/node_modules/.bin/tsx`;
    if ((await isFile($, source)) && (await isFile($, tsx))) return { argv: [tsx, source], cwd: root };
  }
  return { argv: ['inner-thoughts'], cwd: sessionCwd };
}

async function loadLessons($: Engine, cwd: string, options: PluginOptions): Promise<Lessons> {
  const loadedAt = new Date(await $.clock.now()).toISOString();
  const run = await cli($, cwd, options);
  const argv = [...run.argv, 'lessons', '--repo', cwd, '--json', '--limit', '20'];
  if (options.includePending === true) argv.push('--include-pending');
  try {
    const r = await $.process.run(argv, { cwd: run.cwd, env: await withToolPath($), timeoutMs: STARTUP_TIMEOUT_MS });
    if (r.exitCode !== 0) {
      const why = r.stderr.trim().split('\n').pop() ?? `exit ${r.exitCode}`;
      return { repository: cwd, items: [], error: why, loadedAt };
    }
    const line = r.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}';
    const parsed = JSON.parse(line) as { repository?: string; lessons?: Lesson[] };
    return { repository: parsed.repository ?? cwd, items: parsed.lessons ?? [], error: null, loadedAt };
  } catch (err) {
    return { repository: cwd, items: [], error: err instanceof Error ? err.message : String(err), loadedAt };
  }
}

const EMPTY_OVERVIEW = {
  scope: 'repo' as const,
  generatedAt: '',
  lessonsInPlay: 0,
  totals: { sessions: 0, analyzed: 0, approved: 0, pending: 0, rejected: 0 },
  pending: [],
  week: { weekStart: '', sessions: 0, previousSessions: 0, top: [], text: '' },
  weeks: [],
  recent: [],
};

async function loadOverview($: Engine, cwd: string, options: PluginOptions, scope: 'repo' | 'all'): Promise<Overview> {
  const loadedAt = new Date(await $.clock.now()).toISOString();
  const run = await cli($, cwd, options);
  const argv = [...run.argv, 'overview', '--repo', cwd, '--scope', scope, '--json'];
  try {
    const r = await $.process.run(argv, { cwd: run.cwd, env: await withToolPath($), timeoutMs: STARTUP_TIMEOUT_MS });
    if (r.exitCode !== 0) {
      const why = r.stderr.trim().split('\n').pop() ?? `exit ${r.exitCode}`;
      return { ...EMPTY_OVERVIEW, repository: cwd, scope, error: why, loadedAt };
    }
    const line = r.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}';
    const parsed = JSON.parse(line) as Partial<Overview>;
    return { ...EMPTY_OVERVIEW, ...parsed, repository: parsed.repository ?? cwd, scope, error: null, loadedAt };
  } catch (err) {
    return { ...EMPTY_OVERVIEW, repository: cwd, scope, error: err instanceof Error ? err.message : String(err), loadedAt };
  }
}

// The developer's verdict on a recommendation. The lessons are reloaded right
// after, so the band and the next conversation use it. The current
// conversation keeps the system prompt recorded at its first request.
async function review($: Engine, cwd: string, options: PluginOptions, id: string, verdict: 'approve' | 'reject'): Promise<string | null> {
  const run = await cli($, cwd, options);
  try {
    const r = await $.process.run([...run.argv, 'review', id, verdict, '--json'], { cwd: run.cwd, env: await withToolPath($), timeoutMs: 60_000 });
    if (r.exitCode !== 0) return r.stderr.trim().split('\n').pop() ?? `exit ${r.exitCode}`;
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// The file snippet an approved recommendation turns into, for the clipboard.
async function asset($: Engine, cwd: string, options: PluginOptions, id: string): Promise<{ filename: string; text: string } | { error: string }> {
  const run = await cli($, cwd, options);
  try {
    const r = await $.process.run([...run.argv, 'asset', id, '--json'], { cwd: run.cwd, env: await withToolPath($), timeoutMs: 60_000 });
    if (r.exitCode !== 0) return { error: r.stderr.trim().split('\n').pop() ?? `exit ${r.exitCode}` };
    const line = r.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}';
    const parsed = JSON.parse(line) as { filename?: string; text?: string };
    return parsed.text ? { filename: parsed.filename ?? '', text: parsed.text } : { error: 'empty asset' };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function feedback($: Engine, cwd: string, options: PluginOptions, id: string, value: 'completed' | 'none'): Promise<string | null> {
  const run = await cli($, cwd, options);
  try {
    const r = await $.process.run([...run.argv, 'feedback', id, value, '--json'], { cwd: run.cwd, env: await withToolPath($), timeoutMs: 60_000 });
    return r.exitCode === 0 ? null : (r.stderr.trim().split('\n').pop() ?? `exit ${r.exitCode}`);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// Opens a journal page in the system browser (the pane's Link only opens
// https on remote surfaces). The server must be up: `inner-thoughts open`.
async function openInBrowser($: Engine, url: string): Promise<boolean> {
  try {
    const r = await $.process.run(['open', url], { timeoutMs: 10_000 });
    if (r.exitCode === 0) return true;
    const x = await $.process.run(['xdg-open', url], { timeoutMs: 10_000 });
    return x.exitCode === 0;
  } catch {
    return false;
  }
}

function repoName(p: string | null): string {
  return p?.split('/').filter(Boolean).pop() ?? '';
}

async function recordVote($: Engine, cwd: string, options: PluginOptions, c: Compare, winner: 'baseline' | 'lessons' | 'same'): Promise<string> {
  const run = await cli($, cwd, options);
  const argv = [...run.argv, 'compare-vote'];
  const stdin = JSON.stringify({
    winner,
    lessonIds: c.lessonIds,
    prompt: c.prompt,
    repository: cwd,
    model: c.model,
    usage: { baseline: c.baseline, withLessons: c.withLessons },
  });
  try {
    const r = await $.process.run(argv, { cwd: run.cwd, env: await withToolPath($), stdin, timeoutMs: 60_000 });
    if (r.exitCode !== 0) return `vote not saved: ${r.stderr.trim().split('\n').pop() ?? r.exitCode}`;
    const out = JSON.parse(r.stdout.split('\n').find((l) => l.startsWith('{')) ?? '{}') as { marked?: number };
    return winner === 'lessons' && out.marked ? `vote saved · ${out.marked} recommendation(s) marked useful` : 'vote saved';
  } catch (err) {
    return `vote not saved: ${err instanceof Error ? err.message : String(err)}`;
  }
}

// Which answer the vote points at: the picked side, or B when both were about
// the same (it is the one the lessons shaped).
function pickedSide(c: Compare): 'baseline' | 'lessons' {
  return c.vote === 'baseline' ? 'baseline' : 'lessons';
}

// The prompt that hands the picked answer to the agent. The answers were
// written without tools or the code, so the agent is told to verify first.
function planPrompt(c: Compare): string | null {
  const side = pickedSide(c);
  const answer = side === 'baseline' ? c.baseline : c.withLessons;
  if (!answer) return null;
  const letter = side === 'baseline' ? 'A' : 'B';
  return (
    `I asked: "${c.prompt}"\n\n` +
    `I compared two answers with /inner-compare and picked ${letter}. ` +
    'It was drafted without looking at the code, so verify it against this repository before acting. ' +
    'Then carry out the plan below.\n\n' +
    answer.text
  );
}

function tokens(a: Answer): string {
  return `${a.inputTokens + a.outputTokens} tokens · ${a.seconds}s`;
}

// The session's project root, read fresh. The desktop app starts a session in
// a spare folder (~/.claude/spares/spare-…) and moves it into the project
// afterwards, so the cwd seen at session.start can be a throwaway directory
// with no sessions in the journal.
async function sessionRoot($: Engine, fallback: string): Promise<string> {
  try {
    return (await $.session.root()) || fallback;
  } catch {
    return fallback; // engine without session.root()
  }
}

async function loadAll($: Engine, dir: string, options: PluginOptions): Promise<void> {
  const scope = await read($, scopeAtom);
  const [loaded, overview] = await Promise.all([loadLessons($, dir, options), loadOverview($, dir, options, scope)]);
  await update($, lessonsAtom, () => loaded);
  await update($, overviewAtom, () => overview);
}

// ---------------------------------------------------------------- register

export const register: Register = (on, options) => {
  let cwd = '';
  let loadedFor = ''; // the directory the lessons and the overview were loaded for
  // Inner Thoughts' own runs (analysis calls and the background worker, spawned
  // with INNER_THOUGHTS_HOOK_ACTIVE set) get no band, no panes, no lessons, and
  // no CLI calls before their first request. `isInteractive` is not the test: it
  // is false for every SDK session, and the desktop app runs its sessions there.
  let headless = false;

  on('session.start', async ($, e, next) => {
    headless = Boolean(await $.env.get('INNER_THOUGHTS_HOOK_ACTIVE'));
    if (headless) return next(e);
    cwd = await sessionRoot($, e.cwd);
    await $.command.register({
      name: 'inner',
      description: 'Open your Learning Inbox: Inner Thoughts recommendations to review and the week in one line',
    });
    await $.command.register({
      name: 'inner-lessons',
      description: 'Reload and list the Inner Thoughts lessons applied to this session',
    });
    await $.command.register({
      name: 'inner-compare',
      description: 'Answer a prompt with and without your Inner Thoughts lessons, side by side',
      argumentHint: 'prompt',
    });
    loadedFor = cwd;
    await loadAll($, cwd, options);
    return next(e);
  });

  // The lessons ride every request as the last section of the system prompt.
  // When the session moved since they were loaded, load them for the new place.
  on('prompt.compose', async ($, e, next) => {
    if (headless) return next(e);
    cwd = await sessionRoot($, cwd);
    if (cwd !== loadedFor) {
      loadedFor = cwd;
      await loadAll($, cwd, options);
    }
    const { sections } = await next(e);
    const lessons = await read($, lessonsAtom);
    if (!lessons || lessons.items.length === 0) return { sections };
    return { sections: [...sections, { id: SECTION_ID, text: lessonsText(lessons.items), scope: 'session' as const }] };
  });

  on('command.run', { command: 'inner' }, async ($) => {
    const scope = await read($, scopeAtom);
    const o = await loadOverview($, (cwd = await sessionRoot($, cwd)), options, scope);
    await update($, overviewAtom, () => o);
    const placed = await $.ui.open({ id: OVERVIEW_PANE, title: INBOX_TITLE, focus: true });
    if (o.error) return { text: `Inner Thoughts: could not read the journal (${o.error}).` };
    const n = o.pending.length;
    const where = placed.isPlaced ? 'Review them in the Learning Inbox.' : 'Run /inner again to open the Learning Inbox.';
    return {
      text:
        `Inner Thoughts: ${o.totals.sessions} session${o.totals.sessions === 1 ? '' : 's'} in ${scope === 'all' ? 'all repositories' : repoName(o.repository)}, ` +
        `${o.lessonsInPlay} lesson${o.lessonsInPlay === 1 ? '' : 's'} in play, ${n} recommendation${n === 1 ? '' : 's'} to review. ${where}`,
    };
  });

  on('command.run', { command: 'inner-lessons' }, async ($) => {
    const loaded = await loadLessons($, (cwd = await sessionRoot($, cwd)), options);
    await update($, lessonsAtom, () => loaded);
    await update($, isBandHidden, () => false);
    if (loaded.error) return { text: `Inner Thoughts: could not read lessons (${loaded.error}).` };
    if (loaded.items.length === 0) {
      return {
        text:
          `Inner Thoughts: no approved lessons for ${loaded.repository} yet.\n` +
          'Approve recommendations in the journal (inner-thoughts open), or set includePending in the mod config to use the pending ones.',
      };
    }
    const placed = await $.ui.open({ id: LESSONS_PANE, title: 'Inner Thoughts · lessons', focus: true });
    const where = placed.isPlaced ? 'The full list is in the Inner Thoughts · lessons pane.' : 'Run /inner-lessons again to open the full list in a pane.';
    return { text: `Inner Thoughts: ${summaryLine(loaded.items)}.\n${byType(loaded.items)}\n${where}` };
  });

  on('command.run', { command: 'inner-compare' }, async ($, e) => {
    const prompt = e.args.trim();
    if (!prompt) return { text: 'Usage: /inner-compare <prompt>. Answers it twice, with and without your Inner Thoughts lessons.' };
    const lessons = await read($, lessonsAtom);
    const items = lessons?.items ?? [];
    if (items.length === 0) return { text: 'Inner Thoughts: no lessons loaded for this repository, nothing to compare. Run /inner-lessons.' };

    const model = String(options.model || 'sonnet');
    const startedAt = new Date(await $.clock.now()).toISOString();
    const base: Compare = {
      prompt,
      model,
      lessonIds: items.map((l) => l.id),
      status: 'running',
      error: null,
      baseline: null,
      withLessons: null,
      vote: null,
      handedOff: null,
      startedAt,
    };
    await update($, compareAtom, () => base);
    await $.ui.open({ id: PANE, title: 'Inner Thoughts · compare', focus: true });

    const ask = async (system: string): Promise<Answer | { failed: string }> => {
      const t0 = await $.clock.now();
      let r;
      try {
        r = await $.model.complete({ model, prompt, system, maxTokens: 1200, timeoutMs: 180_000 });
      } catch (err) {
        // Rejected before sending (a blocked or unknown model alias): report it in the pane.
        return { failed: err instanceof Error ? err.message : String(err) };
      }
      const seconds = Math.round(((await $.clock.now()) - t0) / 1000);
      if (!r.isAnswered) return { failed: r.reason === 'api-error' ? `${r.reason} ${r.error} (${r.status ?? 'no status'})` : r.reason };
      return { text: r.text.trim(), inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, seconds };
    };

    const [a, b] = await Promise.all([ask(COMPARE_SYSTEM), ask(`${COMPARE_SYSTEM}\n\n${lessonsText(items)}`)]);
    const failed = [a, b].find((x): x is { failed: string } => 'failed' in x);
    await update($, compareAtom, (c) =>
      c
        ? {
            ...c,
            status: failed ? ('failed' as const) : ('done' as const),
            error: failed?.failed ?? null,
            baseline: 'failed' in a ? null : a,
            withLessons: 'failed' in b ? null : b,
          }
        : c,
    );
    if (failed) return { text: `Inner Thoughts: comparison failed (${failed.failed}).` };
    return {
      text: `Inner Thoughts: answered "${prompt}" with and without ${items.length} lesson(s) using ${model}. The two answers are in the Inner Thoughts pane; vote there.`,
    };
  });

  // Band above the prompt: what is in play.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const lessons = await read($, lessonsAtom);
    if (e.props.hasSurvey || lessons === null || (await read($, isBandHidden))) return next(e);
    const { Box, Button, Text } = $.ui.resolve(e);
    const items = lessons.items;
    const toReview = (await read($, overviewAtom))?.pending.length ?? 0;

    let line: string;
    if (lessons.error) line = `could not read lessons (${lessons.error})`;
    else if (items.length === 0) line = 'no approved lessons for this repository yet · approve some in the journal, or /inner-lessons';
    else line = summaryLine(items);

    return (
      <Box flexDirection="row" gap={1}>
        <Text weight="semibold">Inner Thoughts</Text>
        <Text dimColor wrap="truncate-end">
          · {line}
          {toReview > 0 ? ` · ${toReview} to review` : ''}
        </Text>
        {toReview > 0 && (
          <Button key="review" label="Review" onPress={() => $.ui.open({ id: OVERVIEW_PANE, title: INBOX_TITLE, focus: true })} />
        )}
        {items.length > 0 && (
          <Button key="list" label="Show list" onPress={() => $.ui.open({ id: LESSONS_PANE, title: 'Inner Thoughts · lessons', focus: true })} />
        )}
        <Button key="hide" label="Hide" onPress={() => update($, isBandHidden, () => true)} />
      </Box>
    );
  });

  // The Learning Inbox (/inner): triage, nothing else. A focus view of three
  // recommendations to approve, reject or skip (each lesson expands to show
  // the reason), a button to list them all, one sentence on the week, a
  // button to the web dashboard for the trends.
  on('ui.render', { component: 'Pane', requestId: OVERVIEW_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e);
    const o = await read($, overviewAtom);
    const scope = await read($, scopeAtom);
    const expandedIds = await read($, expandedIdsAtom);
    const isInboxExpanded = await read($, inboxExpandedAtom);

    const head = (title: string, meta: string | null) => (
      <Box flexDirection="column">
        <Text dimColor mono size="footnote">
          Inner Thoughts / {INBOX_TITLE}
        </Text>
        <Text weight="bold" size="title" wrap="wrap">
          {title}
        </Text>
        {meta && (
          <Text dimColor size="footnote" wrap="truncate-end">
            {meta}
          </Text>
        )}
      </Box>
    );

    const setScope = (next: 'repo' | 'all') => async () => {
      if (next === scope) return;
      await update($, scopeAtom, () => next);
      const fresh = await loadOverview($, (cwd = await sessionRoot($, cwd)), options, next);
      await update($, overviewAtom, () => fresh);
    };
    const scopeBar = (
      <Box flexDirection="row" gap={1}>
        <Button key="scope-repo" label={o ? repoName(o.repository) || 'This repository' : 'This repository'} dimColor={scope !== 'repo'} onPress={setScope('repo')} />
        <Button key="scope-all" label="All repositories" dimColor={scope !== 'all'} onPress={setScope('all')} />
        <Button
          key="refresh"
          label="Refresh"
          plain
          dimColor
          onPress={async () => {
            const fresh = await loadOverview($, (cwd = await sessionRoot($, cwd)), options, scope);
            await update($, overviewAtom, () => fresh);
          }}
        />
      </Box>
    );

    if (!o || o.error) {
      return (
        <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
          {head(o?.error ? 'Could not read your journal' : 'Loading your journal…', null)}
          {o?.error && (
            <Text color="error" wrap="wrap">
              {o.error}
            </Text>
          )}
          {scopeBar}
        </Box>
      );
    }

    if (o.totals.sessions === 0) {
      return (
        <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
          {head('No sessions yet', scope === 'all' ? 'all repositories' : repoName(o.repository))}
          <Text dimColor wrap="wrap">
            Sessions are imported when they end (inner-thoughts init) or with inner-thoughts ingest.
          </Text>
          {scopeBar}
        </Box>
      );
    }

    const t = o.totals;
    const n = o.pending.length;
    const title = n === 0 ? 'Nothing to review' : `${n} to review`;
    const meta = `${o.lessonsInPlay} lesson${o.lessonsInPlay === 1 ? '' : 's'} in play · ${t.sessions} session${t.sessions === 1 ? '' : 's'} · ${t.approved} approved`;

    // Verdicts: the card leaves at once; the CLI is told after; the lessons
    // (and so the band and the next conversation) are reloaded.
    const verdict = (r: PendingRecommendation, v: 'approve' | 'reject') => async () => {
      await update($, overviewAtom, (cur) =>
        cur
          ? {
              ...cur,
              pending: cur.pending.filter((x) => x.id !== r.id),
              totals: { ...cur.totals, pending: cur.totals.pending - 1, [v === 'approve' ? 'approved' : 'rejected']: cur.totals[v === 'approve' ? 'approved' : 'rejected'] + 1 },
            }
          : cur,
      );
      const err = await review($, (cwd = await sessionRoot($, cwd)), options, r.id, v);
      if (err) {
        $.ui.toast(`Inner Thoughts: could not save the verdict (${err})`);
        const fresh = await loadOverview($, (cwd = await sessionRoot($, cwd)), options, scope);
        await update($, overviewAtom, () => fresh);
        return;
      }
      $.ui.toast(v === 'approve' ? 'Inner Thoughts: approved · applies from your next conversation' : 'Inner Thoughts: rejected');
      const [lessons, fresh] = await Promise.all([loadLessons($, (cwd = await sessionRoot($, cwd)), options), loadOverview($, (cwd = await sessionRoot($, cwd)), options, scope)]);
      await update($, lessonsAtom, () => lessons);
      await update($, overviewAtom, () => fresh);
    };
    // "Skip" sends the card to the back of the queue, so the next hidden one
    // comes into view; nothing is saved.
    const skip = (r: PendingRecommendation) => async () => {
      await update($, overviewAtom, (cur) => (cur ? { ...cur, pending: [...cur.pending.filter((x) => x.id !== r.id), r] } : cur));
    };
    const toggleLesson = (r: PendingRecommendation) => () =>
      update($, expandedIdsAtom, (ids) => (ids.includes(r.id) ? ids.filter((x) => x !== r.id) : [...ids, r.id]));

    // Focus view: the first three; expanded: every one. Hotkeys go to the
    // first card only (two Buttons on one hotkey clash).
    const visible = isInboxExpanded ? o.pending : o.pending.slice(0, FOCUS_COUNT);
    const hasHidden = visible.length < n;
    const reviewCard = (r: PendingRecommendation, index: number) => {
      const isFirst = index === 0;
      const isLessonExpanded = expandedIds.includes(r.id);
      return (
        <Box key={r.id} flexDirection="column" borderStyle="round" borderColor={isFirst ? 'warning' : undefined} borderDimColor={!isFirst} paddingX={1} gap={1}>
          <Box flexDirection="column">
            <Text dimColor size="footnote" wrap="truncate-end">
              {typeLabel(r.assetType)} · {r.title ?? `session ${short(r.sessionId)}`} · {r.startedAt.slice(0, 10)}
              {scope === 'all' && r.repository ? ` · ${repoName(r.repository)}` : ''}
            </Text>
            <Text wrap="wrap">{r.proposedAction}</Text>
            {isLessonExpanded && r.learning && (
              <Text dimColor wrap="wrap">
                {r.learning}
              </Text>
            )}
          </Box>
          <Box flexDirection="row" gap={1}>
            <Button key={`approve-${r.id}`} label="Approve" hotkey={isFirst ? 'a' : undefined} onPress={verdict(r, 'approve')} />
            <Button key={`reject-${r.id}`} label="Reject" hotkey={isFirst ? 'r' : undefined} dimColor onPress={verdict(r, 'reject')} />
            {hasHidden && <Button key={`skip-${r.id}`} label="Skip" hotkey={isFirst ? 's' : undefined} plain dimColor onPress={skip(r)} />}
            {r.learning && (
              <Button
                key={`expand-${r.id}`}
                label={isLessonExpanded ? 'Collapse lesson' : 'Expand lesson'}
                hotkey={isFirst ? 'e' : undefined}
                plain
                dimColor
                onPress={toggleLesson(r)}
              />
            )}
          </Box>
        </Box>
      );
    };
    const inboxToggle = n > FOCUS_COUNT && (
      <Box flexDirection="row" gap={1} alignItems="center">
        <Text dimColor size="footnote">
          {isInboxExpanded ? `Showing all ${n}` : `Showing ${visible.length} of ${n}`}
        </Text>
        <Button key="inbox-toggle" label={isInboxExpanded ? 'Show fewer' : `Show all ${n}`} plain dimColor onPress={() => update($, inboxExpandedAtom, (v) => !v)} />
      </Box>
    );

    // One sentence of context; the trends live in the web dashboard.
    const top = o.week.top[0];
    const prev = o.week.previousSessions;
    const trend = prev === 0 ? '' : o.week.sessions > prev ? `, up from ${prev}` : o.week.sessions < prev ? `, down from ${prev}` : ', same as last week';
    const weekLine =
      `This week: ${o.week.sessions} session${o.week.sessions === 1 ? '' : 's'}${trend}` +
      (top ? `. Most friction: ${top.category.replace(/-/g, ' ')} (${top.count}, mostly ${top.rootCause}).` : '. No friction recorded.');

    return (
      <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
        {head(title, meta)}
        {scopeBar}
        {n === 0 ? (
          <Text dimColor wrap="wrap">
            New recommendations appear here after a session is analyzed.
          </Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {visible.map(reviewCard)}
            {inboxToggle}
          </Box>
        )}
        <Text dimColor wrap="wrap">
          {weekLine}
        </Text>
        <Box flexDirection="row" gap={1}>
          <Button
            key="dashboard"
            label="Open dashboard"
            dimColor
            onPress={async () => {
              const ok = await openInBrowser($, `${WEB_URL}/#/`);
              $.ui.toast(ok ? 'Inner Thoughts: dashboard opened in the browser (needs inner-thoughts open running)' : 'Inner Thoughts: could not open the browser');
            }}
          />
          <Text dimColor size="footnote">
            trends, friction by root cause, full conversations
          </Text>
        </Box>
      </Box>
    );
  });

  // The lessons pane: one card per lesson, grouped by kind, so a long list
  // scrolls instead of flooding the transcript.
  on('ui.render', { component: 'Pane', requestId: LESSONS_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e);
    const lessons = await read($, lessonsAtom);
    const width = e.props.bodyColumns;
    const rule = '─'.repeat(Math.max(0, width));
    const items = lessons?.items ?? [];

    const header = (title: string, meta: string | null) => (
      <Box flexDirection="column">
        <Text dimColor mono size="footnote">
          Inner Thoughts / Lessons
        </Text>
        <Text weight="bold" size="title" wrap="wrap">
          {title}
        </Text>
        {meta && (
          <Text dimColor size="footnote" wrap="wrap">
            {meta}
          </Text>
        )}
        <Text dimColor>{rule}</Text>
      </Box>
    );

    if (!lessons || lessons.error || items.length === 0) {
      const title = lessons?.error ? 'Could not read your lessons' : 'No lessons for this repository yet';
      const body = lessons?.error
        ? lessons.error
        : 'Approve recommendations in the journal (inner-thoughts open), or set includePending in the mod config to use the pending ones. Then run /inner-lessons.';
      return (
        <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
          {header(title, lessons?.repository ?? null)}
          <Box borderStyle="round" borderColor={lessons?.error ? 'error' : undefined} borderDimColor={!lessons?.error} paddingX={1}>
            <Text dimColor wrap="wrap">
              {body}
            </Text>
          </Box>
        </Box>
      );
    }

    const groups = new Map<string, Lesson[]>();
    for (const l of items) groups.set(l.assetType, [...(groups.get(l.assetType) ?? []), l]);
    const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    const loaded = lessons.loadedAt.slice(11, 16);
    const meta = `${byType(items)} · ${lessons.repository} · loaded ${loaded} UTC`;

    // Copy rule puts the asset (a CLAUDE.md rule, a checklist...) on the
    // clipboard; Done records that it was put in place. Both go through the CLI.
    const copyRule = (l: Lesson) => async (press: { surface: 'terminal' | 'desktop' | 'vscode' | 'mobile' }) => {
      const a = await asset($, (cwd = await sessionRoot($, cwd)), options, l.id);
      if ('error' in a) {
        $.ui.toast(`Inner Thoughts: could not build the rule (${a.error})`);
        return;
      }
      const copied = await $.ui.copy({ text: a.text, surface: press.surface });
      $.ui.toast(copied.isCopied ? `Inner Thoughts: copied · paste into ${a.filename}` : 'Inner Thoughts: could not copy');
    };
    const markDone = (l: Lesson) => async () => {
      const done = l.feedback === 'completed';
      const err = await feedback($, (cwd = await sessionRoot($, cwd)), options, l.id, done ? 'none' : 'completed');
      if (err) {
        $.ui.toast(`Inner Thoughts: could not save (${err})`);
        return;
      }
      await update($, lessonsAtom, (cur) => (cur ? { ...cur, items: cur.items.map((x) => (x.id === l.id ? { ...x, feedback: done ? null : 'completed' } : x)) } : cur));
      $.ui.toast(done ? 'Inner Thoughts: marked not done' : 'Inner Thoughts: marked done');
    };

    const card = (l: Lesson) => {
      const pending = l.approval !== 'approved';
      const done = l.feedback === 'completed';
      const from = `${l.title ?? `session ${short(l.sessionId)}`} · ${l.startedAt.slice(0, 10)}${pending ? ' · pending approval' : ''}${done ? ' · done' : ''}`;
      return (
        <Box key={l.id} flexDirection="column" borderStyle="round" borderColor={pending ? 'warning' : done ? 'success' : undefined} borderDimColor={!pending && !done} paddingX={1}>
          <Text wrap="wrap" dimColor={done}>
            {l.proposedAction}
          </Text>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text dimColor size="footnote" wrap="truncate-end">
              {from}
            </Text>
            {!pending && <Button key={`copy-${l.id}`} label="Copy rule" plain dimColor onPress={(press) => copyRule(l)(press)} />}
            {!pending && <Button key={`done-${l.id}`} label={done ? 'Undo done' : 'Done'} plain dimColor onPress={markDone(l)} />}
          </Box>
        </Box>
      );
    };

    return (
      <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
        {header(summaryLine(items), meta)}
        {ordered.map(([type, group]) => (
          <Box key={type} flexDirection="column" gap={1}>
            <Text weight="semibold">
              {typeLabel(type)} <Text dimColor>· {group.length}</Text>
            </Text>
            {group.map(card)}
          </Box>
        ))}
      </Box>
    );
  });

  // The comparison pane: a header with the prompt, two answer cards side by
  // side (A without the lessons, B with them), one vote bar.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e);
    const c = await read($, compareAtom);
    const width = e.props.bodyColumns;
    const rule = '─'.repeat(Math.max(0, width));

    const header = (title: string, meta: string | null) => (
      <Box flexDirection="column">
        <Text dimColor mono size="footnote">
          Inner Thoughts / Compare
        </Text>
        <Text weight="bold" size="title" wrap="wrap">
          {title}
        </Text>
        {meta && (
          <Text dimColor size="footnote" wrap="wrap">
            {meta}
          </Text>
        )}
        <Text dimColor>{rule}</Text>
      </Box>
    );

    if (!c) {
      return (
        <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
          {header('Compare an answer with and without your lessons', null)}
          <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
            <Text weight="semibold">Nothing compared yet</Text>
            <Text dimColor wrap="wrap">
              Run /inner-compare followed by a prompt. The same prompt is answered twice, once as a plain assistant and once with the lessons Inner
              Thoughts learned from your past sessions, so you can see what they change.
            </Text>
          </Box>
        </Box>
      );
    }

    const stacked = width < 90;
    const colWidth = stacked ? width - 2 : Math.floor((width - 3) / 2);
    const n = c.lessonIds.length;
    const lessonsLabel = `${n} lesson${n === 1 ? '' : 's'}`;
    const status = c.status === 'running' ? 'generating both answers…' : c.status === 'failed' ? 'failed' : 'ready to vote';
    const meta = `${c.model} · ${lessonsLabel} in play · ${status}`;

    const card = (letter: string, label: string, note: string, a: Answer | null, accent: boolean) => {
      const picked = c.vote === (letter === 'A' ? 'baseline' : 'lessons');
      return (
        <Box
          flexDirection="column"
          width={colWidth}
          borderStyle="round"
          borderColor={picked ? 'success' : accent ? 'claude' : undefined}
          borderDimColor={!picked && !accent}
          paddingX={1}
          gap={1}
        >
          <Box flexDirection="column">
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text inverse color={accent ? 'claude' : undefined} weight="bold">
                {` ${letter} `}
              </Text>
              <Text weight="semibold">{label}</Text>
              {picked && <Text color="success">✓ your pick</Text>}
            </Box>
            <Text dimColor mono size="footnote">
              {note}
            </Text>
          </Box>
          {a ? (
            <Text wrap="wrap">{a.text}</Text>
          ) : (
            <Text dimColor italic>
              {c.status === 'running' ? 'Generating…' : 'No answer'}
            </Text>
          )}
          {a && (
            <Text dimColor size="footnote" tabular>
              {tokens(a)}
            </Text>
          )}
        </Box>
      );
    };

    const vote = (winner: 'baseline' | 'lessons' | 'same') => async () => {
      await update($, compareAtom, (cur) => (cur ? { ...cur, vote: winner } : cur));
      const outcome = await recordVote($, (cwd = await sessionRoot($, cwd)), options, c, winner);
      $.ui.toast(`Inner Thoughts: ${outcome}`);
    };

    const verdict =
      c.vote === 'baseline' ? 'A, without Inner Thoughts' : c.vote === 'lessons' ? 'B, with your lessons' : 'neither, they were about the same';

    const plan = c.vote === null ? null : planPrompt(c);
    const pickedLetter = pickedSide(c) === 'baseline' ? 'A' : 'B';
    const handOff = (how: 'submitted' | 'filled') => async () => {
      if (!plan) return;
      if (how === 'submitted') {
        await update($, compareAtom, (cur) => (cur ? { ...cur, handedOff: 'submitted' as const } : cur));
        // Not awaited: it settles when the turn does. A dropped prompt is reported then.
        void $.prompt.submit({ text: plan }).then((r: unknown) => {
          if (r && typeof r === 'object' && 'drop' in r) $.ui.toast(`Inner Thoughts: answer ${pickedLetter} was not sent`);
        });
        $.ui.toast(`Inner Thoughts: sent answer ${pickedLetter} to the agent`);
        return;
      }
      const r = await $.prompt.fill({ text: plan });
      if (!r.isFilled) {
        $.ui.toast('Inner Thoughts: could not put the plan in the prompt box');
        return;
      }
      await update($, compareAtom, (cur) => (cur ? { ...cur, handedOff: 'filled' as const } : cur));
      $.ui.toast(`Inner Thoughts: answer ${pickedLetter} is in the prompt box, edit and send`);
    };

    return (
      <Box flexDirection="column" gap={1} paddingX={1} paddingY={1}>
        {header(c.prompt, meta)}
        {c.status === 'failed' && (
          <Box borderStyle="round" borderColor="error" paddingX={1} flexDirection="column">
            <Text color="error" weight="semibold">
              Comparison failed
            </Text>
            <Text dimColor wrap="wrap">
              {c.error}
            </Text>
          </Box>
        )}
        <Box flexDirection={stacked ? 'column' : 'row'} gap={1}>
          {card('A', 'Without Inner Thoughts', 'plain assistant · same model', c.baseline, false)}
          {card('B', 'With your lessons', `${lessonsLabel} from your past sessions`, c.withLessons, true)}
        </Box>
        {c.status === 'done' && c.vote === null && (
          <Box key="vote" borderStyle="round" borderDimColor paddingX={1} flexDirection="column" gap={1}>
            <Box flexDirection="column">
              <Text weight="semibold">Which answer is better?</Text>
              <Text dimColor size="footnote" wrap="wrap">
                A vote for B marks the lessons as useful in your journal. Votes are what calibrate Inner Thoughts.
              </Text>
            </Box>
            <Box flexDirection="row" gap={1}>
              <Button key="vote-a" label="A is better" hotkey="a" onPress={vote('baseline')} />
              <Button key="vote-b" label="B is better" hotkey="b" onPress={vote('lessons')} />
              <Button key="vote-same" label="About the same" hotkey="s" dimColor onPress={vote('same')} />
            </Box>
          </Box>
        )}
        {c.vote !== null && (
          <Box borderStyle="round" borderColor="success" paddingX={1} flexDirection="column">
            <Text color="success" weight="semibold">
              ✓ Vote recorded
            </Text>
            <Text dimColor wrap="wrap">
              You picked {verdict}. Saved to ~/.inner-thoughts/compare-votes.jsonl. Run /inner-compare again to try another prompt.
            </Text>
          </Box>
        )}
        {c.vote !== null && plan && c.handedOff === null && (
          <Box key="run" borderStyle="round" borderDimColor paddingX={1} flexDirection="column" gap={1}>
            <Box flexDirection="column">
              <Text weight="semibold">Hand answer {pickedLetter} to the agent?</Text>
              <Text dimColor size="footnote" wrap="wrap">
                {c.vote === 'same' ? 'Both were about the same, so B is used. ' : ''}
                Run sends it as your next prompt, with a note that it was drafted without looking at the code. Prompt box lets you edit it
                first.
              </Text>
            </Box>
            <Box flexDirection="row" gap={1}>
              <Button key="run-plan" label="Run this plan" hotkey="r" onPress={handOff('submitted')} />
              <Button key="fill-plan" label="Put in prompt box" hotkey="p" dimColor onPress={handOff('filled')} />
            </Box>
          </Box>
        )}
        {c.handedOff !== null && (
          <Text dimColor size="footnote" wrap="wrap">
            {c.handedOff === 'submitted' ? `Answer ${pickedLetter} was sent to the agent as a prompt.` : `Answer ${pickedLetter} was put in the prompt box.`}
          </Text>
        )}
      </Box>
    );
  });
};
