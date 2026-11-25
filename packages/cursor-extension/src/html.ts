// HTML for the three panels. Pure functions of state so they can be tested
// without the editor. Colors come from the editor theme, so the panels match
// whatever theme Cursor is using.
import type { Compare } from './compare.js';
import type { Lesson, Overview, Pending, Scope } from './data.js';

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const typeLabel = (t: string) => t.replace(/_/g, ' ');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => iso.slice(0, 10);

const CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 20px 24px 48px; font: 13px/1.5 var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
main { max-width: 860px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
h1 { margin: 0; font-size: 18px; font-weight: 600; }
h2 { margin: 0 0 8px; font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--vscode-descriptionForeground); }
p { margin: 0; }
.muted { color: var(--vscode-descriptionForeground); }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.spacer { flex: 1; }
.band { padding: 8px 12px; border: 1px solid var(--vscode-panel-border); border-radius: 6px; background: var(--vscode-sideBar-background, transparent); }
.card { padding: 16px; border: 1px solid var(--vscode-panel-border); border-radius: 8px; background: var(--vscode-sideBar-background, transparent); display: flex; flex-direction: column; gap: 10px; }
.card .action { font-size: 15px; font-weight: 600; }
.chip { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; border: 1px solid var(--vscode-panel-border); color: var(--vscode-descriptionForeground); }
.chip.ok { color: var(--vscode-testing-iconPassed, #3fb950); border-color: currentColor; }
button { font: inherit; padding: 4px 12px; border-radius: 4px; border: 1px solid var(--vscode-button-border, transparent); cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.link { padding: 0; border: 0; background: none; color: var(--vscode-textLink-foreground); }
button:disabled { opacity: .5; cursor: default; }
kbd { font: 11px var(--vscode-editor-font-family, monospace); padding: 0 4px; border: 1px solid var(--vscode-panel-border); border-radius: 3px; opacity: .8; }
.why { padding: 8px 12px; border-left: 3px solid var(--vscode-textLink-foreground); background: var(--vscode-textBlockQuote-background, transparent); }
.hidden { display: none; }
.mb { margin-bottom: 8px; }
.mt { margin-top: 8px; }
.mt2 { margin-top: 14px; }
ul { margin: 0; padding: 0; list-style: none; }
li.line { padding: 6px 0; border-bottom: 1px solid var(--vscode-panel-border); display: flex; gap: 10px; align-items: baseline; }
li.line:last-child { border-bottom: 0; }
.err { color: var(--vscode-errorForeground); }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 640px) { .cols { grid-template-columns: 1fr; } }
.answer { white-space: pre-wrap; word-break: break-word; }
.spark { color: var(--vscode-textLink-foreground); }
textarea { width: 100%; min-height: 84px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 4px; padding: 6px 8px; }
`;

// One message channel: every element with data-action posts it to the host.
const SCRIPT = `
const vscode = acquireVsCodeApi();
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const msg = { type: el.dataset.action };
  for (const k of ['id', 'verdict', 'scope', 'winner', 'side']) if (el.dataset[k] !== undefined) msg[k] = el.dataset[k];
  if (msg.type === 'why') { document.getElementById('why')?.classList.toggle('hidden'); return; }
  vscode.postMessage(msg);
});
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '')) return;
  const el = document.querySelector('[data-key="' + e.key.toLowerCase() + '"]');
  if (el) { e.preventDefault(); el.click(); }
});
const prompt = document.getElementById('prompt');
document.getElementById('run')?.addEventListener('click', () => {
  if (prompt && prompt.value.trim()) vscode.postMessage({ type: 'run', prompt: prompt.value.trim() });
});
`;

export function page(title: string, body: string, nonce: string, cspSource: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style nonce="${nonce}">${CSS}</style></head>
<body><main>${body}</main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
}

function spark(points: number[]): string {
  if (points.length < 2) return '';
  const max = Math.max(...points, 1);
  const w = 120;
  const h = 24;
  const xy = points.map((v, i) => `${((i / (points.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ');
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-label="friction per week"><polyline fill="none" stroke="currentColor" stroke-width="1.5" points="${xy}"/></svg>`;
}

const trend = (now: number, before: number) => (now === before ? 'same as last week' : `${now > before ? '↑' : '↓'} from ${before} last week`);

// ------------------------------------------------------------------- review

export interface ReviewState {
  overview: Overview | null;
  error: string | null;
  scope: Scope;
  later: string[]; // ids sent to the back of the queue this session
  note: string | null;
  repoName: string;
}

// "Later" moves a recommendation to the back; the rest keeps its order.
export function queue(pending: Pending[], later: string[]): Pending[] {
  const idx = (id: string) => later.indexOf(id);
  return [...pending.filter((p) => idx(p.id) < 0), ...pending.filter((p) => idx(p.id) >= 0).sort((a, b) => idx(a.id) - idx(b.id))];
}

export function reviewBody(s: ReviewState): string {
  const scopeBtn = (scope: Scope, label: string) =>
    `<button class="${s.scope === scope ? '' : 'secondary'}" data-action="scope" data-scope="${scope}">${label}</button>`;
  const head = `<div class="row"><h1>Inner Thoughts · Review</h1><span class="spacer"></span>${scopeBtn('repo', esc(s.repoName))}${scopeBtn('all', 'All repositories')}<button class="secondary" data-action="refresh">Refresh</button></div>`;
  if (s.error) return `${head}<p class="err" role="alert">${esc(s.error)}</p>`;
  const o = s.overview;
  if (!o) return `${head}<p class="muted">Loading…</p>`;

  const items = queue(o.pending, s.later);
  const band = `<div class="band">${plural(items.length, 'recommendation')} waiting · ${plural(o.lessonsInPlay, 'lesson')} in play${o.lessonsInPlay ? ` · <button class="link" data-action="open-lessons">see lessons</button>` : ''}</div>`;
  const note = s.note ? `<p class="muted" role="status">${esc(s.note)}</p>` : '';

  const first = items[0];
  const card = first
    ? `<section class="card" aria-label="Recommendation">
  <div class="row"><span class="chip">${esc(typeLabel(first.assetType))}</span><span class="muted">1 of ${items.length}</span></div>
  <p class="action">${esc(first.proposedAction)}</p>
  <p class="muted">From ${esc(first.title ?? first.sessionId.slice(0, 8))} · ${day(first.startedAt)}</p>
  <p id="why" class="why hidden">${esc(first.learning)}</p>
  <div class="row">
    <button data-action="review" data-id="${esc(first.id)}" data-verdict="approve" data-key="a">Approve <kbd>a</kbd></button>
    <button class="secondary" data-action="review" data-id="${esc(first.id)}" data-verdict="reject" data-key="r">Reject <kbd>r</kbd></button>
    <button class="secondary" data-action="later" data-id="${esc(first.id)}" data-key="l"${items.length < 2 ? ' disabled' : ''}>Later <kbd>l</kbd></button>
    <button class="secondary" data-action="why" data-key="w">Why? <kbd>w</kbd></button>
  </div>
</section>`
    : `<section class="card"><p class="action">Nothing waiting for a verdict.</p><p class="muted">New recommendations show up here after a session is analyzed.</p></section>`;

  const top = o.week.top.length
    ? `<ul>${o.week.top.map((t) => `<li class="line"><span>${esc(t.category.replace(/-/g, ' '))}</span><span class="muted">${t.count}× · ${esc(t.rootCause)}${t.count !== t.previous ? ` (${t.previous} last week)` : ''}</span></li>`).join('')}</ul>`
    : '<p class="muted">No friction recorded this week.</p>';
  const week = `<section><h2>This week</h2>
  <p>${plural(o.week.sessions, 'session')} (${trend(o.week.sessions, o.week.previousSessions)}) ${spark(o.weeks.map((w) => w.friction))}</p>
  ${top}</section>`;

  const recent = o.recent.length
    ? `<ul>${o.recent.slice(0, 6).map((r) => `<li class="line"><span class="muted">${day(r.startedAt)}</span><span>${esc(r.title ?? r.task)}</span>${r.pending ? `<span class="chip">${r.pending} to review</span>` : ''}</li>`).join('')}</ul>`
    : '<p class="muted">No analyzed sessions yet.</p>';

  return `${head}${band}${note}${card}${week}<section><h2>Latest sessions</h2>${recent}</section>`;
}

// ------------------------------------------------------------------ lessons

export interface LessonsState {
  lessons: Lesson[] | null;
  error: string | null;
  repoName: string;
  note: string | null;
}

export function lessonsBody(s: LessonsState): string {
  const head = `<div class="row"><h1>Inner Thoughts · Lessons</h1><span class="spacer"></span><button class="secondary" data-action="refresh">Refresh</button></div>`;
  if (s.error) return `${head}<p class="err" role="alert">${esc(s.error)}</p>`;
  if (!s.lessons) return `${head}<p class="muted">Loading…</p>`;
  const items = s.lessons;
  if (items.length === 0) {
    return `${head}<div class="band">No approved lessons for ${esc(s.repoName)} yet. Approve recommendations in <button class="link" data-action="open-review">Review</button>.</div>`;
  }
  const sessions = new Set(items.map((l) => l.sessionId)).size;
  const groups = new Map<string, Lesson[]>();
  for (const l of items) groups.set(l.assetType, [...(groups.get(l.assetType) ?? []), l]);
  const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const note = s.note ? `<p class="muted" role="status">${esc(s.note)}</p>` : '';
  const cards = ordered
    .map(
      ([type, list]) => `<section><h2>${esc(typeLabel(type))} · ${list.length}</h2>${list
        .map((l) => {
          const done = l.feedback === 'completed';
          const approved = l.approval === 'approved';
          return `<div class="card mb">
  <p class="action">${esc(l.proposedAction)}</p>
  <p class="muted">${esc(l.learning)}</p>
  <p class="muted">Session ${esc(l.sessionId.slice(0, 8))}${l.title ? ` “${esc(l.title)}”` : ''} · ${day(l.startedAt)}${approved ? '' : ' · <span class="chip">pending approval</span>'}</p>
  ${approved ? `<div class="row"><button class="secondary" data-action="copy" data-id="${esc(l.id)}">Copy rule</button>${done ? '<span class="chip ok">in place ✓</span>' : `<button class="secondary" data-action="done" data-id="${esc(l.id)}">Done</button>`}</div>` : ''}
</div>`;
        })
        .join('')}</section>`,
    )
    .join('');
  return `${head}<div class="band">${plural(items.length, 'lesson')} from ${plural(sessions, 'past session')} applied to ${esc(s.repoName)}</div>${note}${cards}`;
}

// ------------------------------------------------------------------ compare

export interface CompareState {
  compare: Compare | null;
  lessonsCount: number;
  note: string | null;
}

const tokensLine = (a: { inputTokens: number; outputTokens: number; seconds: number }) => `${a.inputTokens + a.outputTokens} tokens · ${a.seconds}s`;

export function compareBody(s: CompareState): string {
  const head = `<div class="row"><h1>Inner Thoughts · Compare</h1></div>`;
  const form = `<section><h2>Prompt</h2><textarea id="prompt" aria-label="Prompt to compare" placeholder="Ask something you would ask the agent in this repository"></textarea>
<div class="row mt"><button id="run">Compare</button><span class="muted">Answers it twice with your Cursor model: plain, and with ${plural(s.lessonsCount, 'lesson')}. A few cents.</span></div></section>`;
  const note = s.note ? `<p class="muted" role="status">${esc(s.note)}</p>` : '';
  const c = s.compare;
  if (!c) return `${head}${form}${note}`;
  if (c.status === 'failed') return `${head}<p class="err" role="alert">The comparison failed: ${esc(c.error ?? 'unknown error')}</p>${form}`;

  const col = (label: string, a: { text: string; inputTokens: number; outputTokens: number; seconds: number } | null, side: 'baseline' | 'lessons') => `<div class="card">
  <h2>${label}</h2>
  <p class="answer">${esc(a?.text ?? '')}</p>
  <p class="muted">${a ? tokensLine(a) : ''}</p>
  <div class="row"><button class="secondary" data-action="copy-answer" data-side="${side}">Copy answer</button></div>
</div>`;
  const vote = c.vote
    ? `<p role="status">You picked ${c.vote === 'baseline' ? 'A (without lessons)' : c.vote === 'lessons' ? 'B (with lessons)' : 'about the same'}. Saved to ~/.inner-thoughts/compare-votes.jsonl.</p>`
    : `<div class="row mt2"><span>Which answer is better?</span>
<button data-action="vote" data-winner="baseline">A</button><button data-action="vote" data-winner="lessons">B</button><button class="secondary" data-action="vote" data-winner="same">About the same</button></div>`;
  return `${head}${form}${note}<section><h2>${esc(c.prompt.slice(0, 120))}</h2>
<div class="cols">${col('A · without lessons', c.baseline, 'baseline')}${col('B · with lessons', c.withLessons, 'lessons')}</div>${vote}</section>`;
}
