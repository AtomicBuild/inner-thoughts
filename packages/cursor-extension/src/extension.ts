// Inner Thoughts inside Cursor: a status item for the lessons in play, a
// triage panel (approve / reject / later / why), a lessons panel and a
// with/without-lessons comparison. The counterpart of packages/claude-mod; the
// data and the rules live in the CLI, this file only shows them.
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { resolveCli } from './cli.js';
import { runCompare, type Compare } from './compare.js';
import { Journal, type Lesson, type Scope } from './data.js';
import { compareBody, lessonsBody, page, reviewBody, type CompareState, type LessonsState, type ReviewState } from './html.js';

type Msg = { type: string; id?: string; verdict?: 'approve' | 'reject'; scope?: Scope; winner?: 'baseline' | 'lessons' | 'same'; side?: 'baseline' | 'lessons'; prompt?: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function activate(context: vscode.ExtensionContext): void {
  const settings = () => vscode.workspace.getConfiguration('innerThoughts');
  const journal = () => new Journal(resolveCli(String(settings().get('command') ?? '')));
  const includePending = () => settings().get<boolean>('includePending') === true;
  const repo = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null;
  const repoName = () => repo()?.split('/').pop() ?? 'this repository';

  // ----------------------------------------------------------- status item
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'innerThoughts.review';
  context.subscriptions.push(status);

  async function refreshStatus(): Promise<void> {
    const dir = repo();
    if (!dir) return status.hide();
    try {
      const o = await journal().overview(dir, 'repo');
      status.text = `$(lightbulb) ${o.lessonsInPlay} ${o.lessonsInPlay === 1 ? 'lesson' : 'lessons'}${o.pending.length ? ` · ${o.pending.length} to review` : ''}`;
      status.tooltip = `Inner Thoughts: ${o.lessonsInPlay} lessons in play for ${repoName()}. Click to ${o.pending.length ? 'review recommendations' : 'see them'}.`;
      status.command = o.pending.length || !o.lessonsInPlay ? 'innerThoughts.review' : 'innerThoughts.lessons';
    } catch (e) {
      status.text = '$(lightbulb) Inner Thoughts';
      status.tooltip = `Inner Thoughts is not reachable: ${message(e)}`;
      status.command = 'innerThoughts.review';
    }
    status.show();
  }

  // ----------------------------------------------------------------- panels
  function makePanel(id: string, title: string, onMessage: (m: Msg) => Promise<void>): { show: (render: () => string) => void; panel: () => vscode.WebviewPanel | undefined } {
    let panel: vscode.WebviewPanel | undefined;
    let render: () => string = () => '';
    const paint = () => {
      if (!panel) return;
      const nonce = randomBytes(16).toString('base64');
      panel.webview.html = page(title, render(), nonce, panel.webview.cspSource);
    };
    return {
      panel: () => panel,
      show: (r) => {
        render = r;
        if (!panel) {
          panel = vscode.window.createWebviewPanel(id, title, vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
          panel.onDidDispose(() => (panel = undefined), null, context.subscriptions);
          panel.webview.onDidReceiveMessage((m: Msg) => onMessage(m).catch((e) => vscode.window.showErrorMessage(`Inner Thoughts: ${message(e)}`)).finally(paint), null, context.subscriptions);
        } else panel.reveal(undefined, true);
        paint();
      },
    };
  }

  // ----------------------------------------------------------------- review
  const review: ReviewState = { overview: null, error: null, scope: 'repo', later: [], note: null, repoName: '' };

  async function loadReview(): Promise<void> {
    const dir = repo();
    review.repoName = repoName();
    if (!dir) {
      review.error = 'Open a folder first: Inner Thoughts reviews the journal of the repository you are working in.';
      return;
    }
    try {
      review.overview = await journal().overview(dir, review.scope);
      review.error = null;
    } catch (e) {
      review.error = message(e);
    }
  }

  const reviewPanel = makePanel('innerThoughtsReview', 'Inner Thoughts · Review', async (m) => {
    review.note = null;
    if (m.type === 'review' && m.id && m.verdict) {
      await journal().review(m.id, m.verdict);
      review.note = m.verdict === 'approve' ? 'Approved. It is a lesson now and applies from the next conversation.' : 'Rejected.';
    } else if (m.type === 'later' && m.id) review.later = [...review.later.filter((x) => x !== m.id), m.id];
    else if (m.type === 'scope' && m.scope) review.scope = m.scope;
    else if (m.type === 'open-lessons') return void vscode.commands.executeCommand('innerThoughts.lessons');
    await loadReview();
    void refreshStatus();
  });

  // ---------------------------------------------------------------- lessons
  const lessons: LessonsState = { lessons: null, error: null, repoName: '', note: null };
  let lessonList: Lesson[] = [];

  async function loadLessons(): Promise<void> {
    const dir = repo();
    lessons.repoName = repoName();
    if (!dir) {
      lessons.error = 'Open a folder first.';
      return;
    }
    try {
      lessonList = await journal().lessons(dir, includePending());
      lessons.lessons = lessonList;
      lessons.error = null;
    } catch (e) {
      lessons.error = message(e);
    }
  }

  const lessonsPanel = makePanel('innerThoughtsLessons', 'Inner Thoughts · Lessons', async (m) => {
    lessons.note = null;
    if (m.type === 'copy' && m.id) {
      const asset = await journal().asset(m.id);
      await vscode.env.clipboard.writeText(asset.text);
      lessons.note = `Copied the rule for ${asset.filename}. Paste it where it belongs, then press Done.`;
    } else if (m.type === 'done' && m.id) {
      await journal().feedback(m.id, 'completed');
      lessons.note = 'Marked as in place.';
    } else if (m.type === 'open-review') return void vscode.commands.executeCommand('innerThoughts.review');
    await loadLessons();
  });

  // ---------------------------------------------------------------- compare
  const cmp: CompareState = { compare: null, lessonsCount: 0, note: null };

  const comparePanel = makePanel('innerThoughtsCompare', 'Inner Thoughts · Compare', async (m) => {
    cmp.note = null;
    const dir = repo();
    if (m.type === 'run' && m.prompt && dir) {
      await loadLessons();
      if (lessonList.length === 0) {
        cmp.note = 'No lessons loaded for this repository, so there is nothing to compare. Approve some in Review.';
        return;
      }
      cmp.lessonsCount = lessonList.length;
      cmp.note = 'Asking Cursor twice… this takes up to a minute.';
      comparePanel.show(() => compareBody(cmp));
      cmp.compare = await runCompare(m.prompt, lessonList);
      cmp.note = null;
    } else if (m.type === 'vote' && m.winner && cmp.compare && dir) {
      const c: Compare = cmp.compare;
      const marked = await journal().vote({ winner: m.winner, lessonIds: c.lessonIds, prompt: c.prompt, repository: dir, model: 'cursor-default', usage: { baseline: c.baseline, withLessons: c.withLessons } });
      cmp.compare = { ...c, vote: m.winner };
      cmp.note = m.winner === 'lessons' && marked ? `Vote saved · ${marked} recommendation(s) marked useful.` : 'Vote saved.';
    } else if (m.type === 'copy-answer' && m.side && cmp.compare) {
      const a = m.side === 'baseline' ? cmp.compare.baseline : cmp.compare.withLessons;
      if (a) {
        await vscode.env.clipboard.writeText(a.text);
        cmp.note = 'Answer copied. Paste it in the chat; it was drafted without looking at the code, so ask the agent to verify it first.';
      }
    }
  });

  // --------------------------------------------------------------- commands
  context.subscriptions.push(
    vscode.commands.registerCommand('innerThoughts.review', async () => {
      await loadReview();
      reviewPanel.show(() => reviewBody(review));
    }),
    vscode.commands.registerCommand('innerThoughts.lessons', async () => {
      await loadLessons();
      lessonsPanel.show(() => lessonsBody(lessons));
    }),
    vscode.commands.registerCommand('innerThoughts.compare', async () => {
      await loadLessons();
      cmp.lessonsCount = lessonList.length;
      cmp.compare = null;
      comparePanel.show(() => compareBody(cmp));
    }),
    vscode.commands.registerCommand('innerThoughts.refresh', async () => {
      await Promise.all([loadReview(), loadLessons(), refreshStatus()]);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void refreshStatus()),
    vscode.window.onDidChangeWindowState((s) => s.focused && void refreshStatus()),
  );

  void refreshStatus();
  const timer = setInterval(() => void refreshStatus(), 120_000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
}

export function deactivate(): void {}
