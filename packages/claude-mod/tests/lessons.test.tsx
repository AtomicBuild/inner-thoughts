import { expect, test } from 'claude-code/testing';

const LESSONS = {
  repository: '/repo',
  lessons: [
    {
      id: 'rec-1',
      assetType: 'project_rule',
      proposedAction: 'Run pg_dump with --disable-row-security when refreshing staging.',
      learning: 'RLS policies silently drop rows from the dump.',
      approval: 'approved',
      feedback: null,
      sessionId: '1b4ebdf5-0000-0000-0000-000000000000',
      title: 'Staging refresh',
      repository: '/repo',
      startedAt: '2026-10-23T10:00:00.000Z',
    },
    {
      id: 'rec-2',
      assetType: 'checklist',
      proposedAction: 'Remove containers with docker rm -f -v so volumes do not pile up.',
      learning: 'Stale volumes made the next test run use old data.',
      approval: 'approved',
      feedback: null,
      sessionId: '1b4ebdf5-0000-0000-0000-000000000000',
      title: 'Staging refresh',
      repository: '/repo',
      startedAt: '2026-10-23T10:00:00.000Z',
    },
  ],
};

const OVERVIEW = {
  repository: '/repo',
  scope: 'repo',
  generatedAt: '2026-11-13T00:00:00.000Z',
  lessonsInPlay: 2,
  totals: { sessions: 9, analyzed: 7, approved: 2, pending: 5, rejected: 0 },
  pending: [
    {
      id: 'rec-9',
      assetType: 'checklist',
      proposedAction: 'Run the mod from a second repository before calling it done.',
      learning: 'Same-repo testing hides PATH and cwd assumptions.',
      sessionId: 'cc8c4b3f-0000-0000-0000-000000000000',
      title: 'Mod rollout',
      repository: '/repo',
      startedAt: '2026-11-16T10:00:00.000Z',
    },
    {
      id: 'rec-10',
      assetType: 'personal_guideline',
      proposedAction: 'Ask whether a mod should load in every session before editing settings.json.',
      learning: 'settings.json was edited twice.',
      sessionId: 'cc8c4b3f-0000-0000-0000-000000000000',
      title: 'Mod rollout',
      repository: '/repo',
      startedAt: '2026-11-16T10:00:00.000Z',
    },
    {
      id: 'rec-11',
      assetType: 'project_rule',
      proposedAction: 'Pin the Node version with Volta before running native builds.',
      learning: 'The default Node crashed on better-sqlite3.',
      sessionId: 'dd1e2f3a-0000-0000-0000-000000000000',
      title: 'Native deps',
      repository: '/repo',
      startedAt: '2026-11-17T10:00:00.000Z',
    },
    {
      id: 'rec-12',
      assetType: 'checklist',
      proposedAction: 'Close every browser tab you opened before ending the turn.',
      learning: 'Tabs piled up across sessions.',
      sessionId: 'dd1e2f3a-0000-0000-0000-000000000000',
      title: 'Native deps',
      repository: '/repo',
      startedAt: '2026-11-17T10:00:00.000Z',
    },
    {
      id: 'rec-13',
      assetType: 'personal_guideline',
      proposedAction: 'Name the exact commands when asking for a demo script.',
      learning: 'A generic scope needed two rewrites.',
      sessionId: 'ee4f5a6b-0000-0000-0000-000000000000',
      title: 'Demo script',
      repository: '/repo',
      startedAt: '2026-11-18T10:00:00.000Z',
    },
  ],
  week: {
    weekStart: '2026-11-09',
    sessions: 7,
    previousSessions: 2,
    top: [{ category: 'debug-loop', count: 3, previous: 0, rootCause: 'agent' }],
    text: 'Week of 2026-11-09: 7 sessions (previous week 2).',
  },
  weeks: [
    { weekStart: '2026-11-02', sessions: 3, friction: 0 },
    { weekStart: '2026-11-09', sessions: 7, friction: 11 },
  ],
  recent: [
    {
      sessionId: 'cc8c4b3f-0000-0000-0000-000000000000',
      title: 'Mod rollout',
      repository: '/repo',
      startedAt: '2026-11-16T10:00:00.000Z',
      task: 'Build the mod',
      learning: 'Validate from a second cwd.',
      pending: 2,
    },
  ],
};

const COMPOSE = {
  model: 'claude-sonnet-5-5',
  promptModel: 'claude-sonnet-5-5',
  surfaces: ['desktop' as const],
  tools: ['Bash'],
  outputStyle: null,
  traits: [],
};

const BAND = {
  plugin: 'inner-thoughts',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const;

// The engine beneath the mod: the CLI answers `lessons` with `stdout` and
// `overview` with the fixture; `review` and the browser succeed. The argv of
// every CLI call is kept in `calls`, and the slash commands the mod registers
// in `commands`. `opts.env` is the environment the mod reads.
const calls: string[][] = [];
const commands: string[] = [];
function engine(on: Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1], stdout: string, exitCode = 0, opts: { everyPathIsAFile?: boolean; env?: Record<string, string> } = {}) {
  calls.length = 0;
  commands.length = 0;
  on('command.register', (_, e) => {
    commands.push(e.name);
    return { value: { command: e.name } };
  });
  on('clock.now', () => ({ value: 1_763_000_000_000 }));
  on('env.get', (_, e) => ({ value: opts.env?.[e.name] }));
  on('fs.stat', () => (opts.everyPathIsAFile ? { value: { kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false } } : { deny: 'not here' }));
  on('process.run', (_, e) => {
    calls.push([...e.argv]);
    const sub = e.argv[1];
    const ok = (out: string) => ({ value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } });
    if (sub === 'overview') return exitCode ? { value: { exitCode, stdout: '', stderr: 'boom', isStdoutTruncated: false, isStderrTruncated: false } } : ok(JSON.stringify(OVERVIEW));
    if (sub === 'review') return ok(JSON.stringify({ id: e.argv[2], approval: e.argv[3] === 'approve' ? 'approved' : 'rejected' }));
    if (sub === 'asset') return ok(JSON.stringify({ id: e.argv[2], filename: 'CLAUDE.md', text: '- Run pg_dump with --disable-row-security.' }));
    if (sub === 'feedback') return ok(JSON.stringify({ id: e.argv[2], feedback: e.argv[3] === 'none' ? null : e.argv[3] }));
    if (e.argv[0] === 'open') return ok('');
    return { value: { exitCode, stdout, stderr: exitCode ? 'boom' : '', isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' as const }] }));
}

test('the lessons ride the system prompt and the band says so', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  const { sections } = await $.prompt.compose(COMPOSE);
  expect(sections.map((s) => s.id)).toEqual(['intro', 'inner-thoughts:lessons']);
  const mine = sections.find((s) => s.id === 'inner-thoughts:lessons');
  expect(mine?.scope).toBe('session');
  expect(mine?.text).toContain('--disable-row-security');
  expect(mine?.text).toContain('session 1b4ebdf5');

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface });
    const line = await ui.find({ type: 'Text', text: /lessons from/ });
    expect(line?.text).toContain('2 lessons from 1 past session');
    expect(line?.text).toContain('5 to review'); // the overview's pending count rides the band
    expect(await ui.find({ type: 'Button', text: 'Review' })).toBeDefined();
    expect(await ui.find({ type: 'Text', text: /docker rm/ })).toBeUndefined(); // the list lives in the pane, not the band
    await ui.unmount();
  }
});

const LESSONS_PANE = {
  plugin: 'inner-thoughts',
  component: 'Pane',
  requestId: 'inner-lessons',
  props: {
    title: 'Inner Thoughts · lessons',
    isFocused: false,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const;

test('/inner-lessons answers with a summary and lists the lessons in a pane', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  on('ui.open', () => ({ value: { isPlaced: true } }));
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  const { text } = await $.command.run({
    command: 'inner-lessons',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });
  expect(text).toContain('2 lessons from 1 past session');
  expect(text).toContain('checklist 1 · project rule 1');
  expect(text).not.toContain('docker rm'); // no wall of text in the transcript

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...LESSONS_PANE, surface });
    expect((await ui.find({ type: 'Text', text: /2 lessons from/ }))?.text).toContain('applied to this conversation');
    expect((await ui.find({ type: 'Text', text: /^project rule/ }))?.text).toContain('project rule');
    expect((await ui.find({ type: 'Text', text: /docker rm/ }))?.text).toContain('docker rm -f -v');
    expect(await ui.find({ type: 'Text', text: /RLS policies/ })).toBeUndefined(); // the reason stays out of the card
    expect((await ui.find({ type: 'Text', text: /Staging refresh/ }))?.text).toContain('2026-10-23');
    await ui.unmount();
  }
});

test('without lessons the prompt is left alone and the band explains', async ($, on) => {
  engine(on, JSON.stringify({ repository: '/repo', lessons: [] }));
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  const { sections } = await $.prompt.compose(COMPOSE);
  expect(sections.map((s) => s.id)).toEqual(['intro']);

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' });
  expect((await ui.find({ type: 'Text', text: /no approved lessons/ }))?.text).toContain('no approved lessons');
  await ui.unmount();
});

test('an Inner Thoughts analysis run gets no commands, no lessons and no CLI calls', async ($, on) => {
  engine(on, JSON.stringify(LESSONS), 0, { env: { INNER_THOUGHTS_HOOK_ACTIVE: '1' } });
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false });

  const { sections } = await $.prompt.compose(COMPOSE);
  expect(sections.map((s) => s.id)).toEqual(['intro']);
  expect(commands).toEqual([]);
  expect(calls).toEqual([]);
});

test('a desktop app session (SDK, not interactive) still gets the commands and the lessons', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  await $.session.start({ cwd: '/repo', surface: null, isInteractive: false });

  const { sections } = await $.prompt.compose(COMPOSE);
  expect(commands).toEqual(['inner', 'inner-lessons', 'inner-compare']);
  expect(sections.map((s) => s.id)).toEqual(['intro', 'inner-thoughts:lessons']);
});

test('a CLI that fails is reported, not fatal', async ($, on) => {
  engine(on, '', 1);
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  const { sections } = await $.prompt.compose(COMPOSE);
  expect(sections.map((s) => s.id)).toEqual(['intro']);

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' });
  expect((await ui.find({ type: 'Text', text: /could not read/ }))?.text).toContain('boom');
  await ui.unmount();
});

const PANE = {
  plugin: 'inner-thoughts',
  component: 'Pane',
  requestId: 'inner-compare',
  props: {
    title: 'Inner Thoughts · compare',
    isFocused: false,
    bodyColumns: 120,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const;

test('the compare pane draws both answers as cards and records a vote', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  on('ui.open', () => ({ value: { isPlaced: true } }));
  on('model.complete', (_, e) => ({
    value: {
      isAnswered: true as const,
      text: e.system?.includes('Inner Thoughts') ? 'Use --disable-row-security.' : 'Run pg_dump as usual.',
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }));
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  for (const surface of ['terminal', 'desktop'] as const) {
    const empty = await $.ui.mount({ ...PANE, surface });
    expect((await empty.find({ type: 'Text', text: /Nothing compared yet/ }))?.text).toContain('Nothing compared yet');
    await empty.unmount();
  }

  const { text } = await $.command.run({
    command: 'inner-compare',
    args: 'How do I refresh staging?',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });
  expect(text).toContain('with and without 2 lesson(s)');

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface });
    expect((await ui.find({ type: 'Text', text: /How do I refresh staging/ }))?.text).toBe('How do I refresh staging?');
    expect((await ui.find({ type: 'Text', text: /Run pg_dump as usual/ }))?.text).toContain('pg_dump');
    expect((await ui.find({ type: 'Text', text: /disable-row-security/ }))?.text).toContain('--disable-row-security');
    expect((await ui.find({ type: 'Text', text: /120 tokens/ }))?.text).toContain('120 tokens');
    expect(await ui.find({ type: 'Text', text: /Which answer is better/ })).toBeDefined();
    await ui.unmount();
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  await ui.press({ key: 'vote-b' });
  expect((await ui.find({ type: 'Text', text: /Vote recorded/ }))?.text).toContain('Vote recorded');
  expect((await ui.find({ type: 'Text', text: /your pick/ }))?.text).toContain('your pick');
  expect(await ui.find({ type: 'Text', text: /Which answer is better/ })).toBeUndefined();
  expect((await ui.find({ type: 'Text', text: /Hand answer B/ }))?.text).toContain('Hand answer B to the agent');
  await ui.unmount();
});

test('after the vote the picked answer can be handed to the agent', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  on('ui.open', () => ({ value: { isPlaced: true } }));
  on('model.complete', (_, e) => ({
    value: {
      isAnswered: true as const,
      text: e.system?.includes('Inner Thoughts') ? 'Use --disable-row-security.' : 'Run pg_dump as usual.',
      usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  }));
  const submitted: string[] = [];
  const filled: string[] = [];
  on('prompt.submit', (_, e) => {
    submitted.push(e.text);
    return { text: e.text };
  });
  on('prompt.fill', (_, e) => {
    filled.push(e.text);
    return { isFilled: true, cursor: e.text.length };
  });
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });
  await $.command.run({
    command: 'inner-compare',
    args: 'How do I refresh staging?',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });

  // Before the vote there is nothing to run.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' });
  expect(await ui.find({ type: 'Button', key: 'run-plan' })).toBeUndefined();

  // A vote for A, then "Run this plan": A's text goes out as a prompt, once.
  await ui.press({ key: 'vote-a' });
  await ui.press({ key: 'run-plan' });
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toContain('I asked: "How do I refresh staging?"');
  expect(submitted[0]).toContain('picked A');
  expect(submitted[0]).toContain('verify it against this repository');
  expect(submitted[0]).toContain('Run pg_dump as usual.');
  expect(submitted[0]).not.toContain('disable-row-security');
  expect(filled).toHaveLength(0);
  expect((await ui.find({ type: 'Text', text: /sent to the agent/ }))?.text).toContain('Answer A was sent to the agent');
  expect(await ui.find({ type: 'Button', key: 'run-plan' })).toBeUndefined(); // not offered twice
  await ui.unmount();

  // A new comparison voted "same" falls back to B, and the prompt box path only fills.
  await $.command.run({
    command: 'inner-compare',
    args: 'How do I refresh staging?',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' });
  await again.press({ key: 'vote-same' });
  expect((await again.find({ type: 'Text', text: /about the same, so B/ }))?.text).toContain('B is used');
  await again.press({ key: 'fill-plan' });
  expect(submitted).toHaveLength(1);
  expect(filled).toHaveLength(1);
  expect(filled[0]).toContain('picked B');
  expect(filled[0]).toContain('Use --disable-row-security.');
  expect((await again.find({ type: 'Text', text: /prompt box/ }))?.text).toContain('Answer B was put in the prompt box');
  await again.unmount();
});

const OVERVIEW_PANE = {
  plugin: 'inner-thoughts',
  component: 'Pane',
  requestId: 'inner',
  props: {
    title: 'Learning Inbox',
    isFocused: false,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const;

test('/inner opens the Learning Inbox: three recommendations in focus, one line on the week', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  const opened: string[] = [];
  on('ui.open', (_, e) => {
    opened.push(e.title ?? '');
    return { value: { isPlaced: true } };
  });
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  const { text } = await $.command.run({
    command: 'inner',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });
  expect(opened).toEqual(['Learning Inbox']);
  expect(text).toContain('9 sessions in repo');
  expect(text).toContain('2 lessons in play, 5 recommendations to review');
  expect(text).toContain('Learning Inbox');
  expect(text).not.toContain('second repository'); // the cards live in the pane

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...OVERVIEW_PANE, surface });
    expect((await ui.find({ type: 'Text', text: /^5 to review$/ }))?.text).toBe('5 to review');
    // Focus view: the first three, the rest behind "Show all".
    expect((await ui.find({ type: 'Text', text: /second repository/ }))?.text).toContain('Run the mod from a second repository');
    expect((await ui.find({ type: 'Text', text: /settings\.json/ }))?.text).toContain('settings.json');
    expect((await ui.find({ type: 'Text', text: /Pin the Node version/ }))?.text).toContain('Volta');
    expect(await ui.find({ type: 'Text', text: /browser tab/ })).toBeUndefined();
    expect(await ui.find({ type: 'Text', text: /demo script/ })).toBeUndefined();
    expect((await ui.find({ type: 'Text', text: /Showing 3 of 5/ }))?.text).toContain('Showing 3 of 5');
    expect(await ui.find({ type: 'Button', text: 'Show all 5' })).toBeDefined();
    // The reasons stay collapsed; each card has its own controls.
    expect(await ui.find({ type: 'Text', text: /Same-repo testing/ })).toBeUndefined();
    expect(await ui.find({ type: 'Button', key: 'approve-rec-11' })).toBeDefined();
    expect(await ui.find({ type: 'Button', text: 'Skip' })).toBeDefined();
    expect(await ui.find({ type: 'Button', text: 'Later' })).toBeUndefined();
    expect(await ui.find({ type: 'Button', text: 'Expand lesson' })).toBeDefined();
    expect(await ui.find({ type: 'Button', text: 'Why?' })).toBeUndefined();
    expect((await ui.find({ type: 'Text', text: /This week: 7 sessions, up from 2/ }))?.text).toContain('Most friction: debug loop (3, mostly agent)');
    expect(await ui.find({ type: 'Text', text: /Validate from a second cwd/ })).toBeUndefined(); // no session list in the pane
    expect(await ui.find({ type: 'Button', text: 'Open dashboard' })).toBeDefined();
    await ui.unmount();
  }
});

test('Expand lesson shows one reason, Skip brings a hidden card in, Show all lists every one', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  on('ui.open', () => ({ value: { isPlaced: true } }));
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });
  await $.command.run({ command: 'inner', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } });

  const ui = await $.ui.mount({ ...OVERVIEW_PANE, surface: 'desktop' });
  await ui.press({ key: 'expand-rec-9' });
  expect((await ui.find({ type: 'Text', text: /Same-repo testing/ }))?.text).toContain('Same-repo testing');
  expect(await ui.find({ type: 'Text', text: /edited twice/ })).toBeUndefined(); // only that card's lesson
  expect(await ui.find({ type: 'Button', text: 'Collapse lesson' })).toBeDefined();

  await ui.press({ key: 'skip-rec-9' });
  expect(await ui.find({ type: 'Text', text: /second repository/ })).toBeUndefined();
  expect((await ui.find({ type: 'Text', text: /browser tab/ }))?.text).toContain('Close every browser tab');
  expect(calls.some((c) => c[1] === 'review')).toBe(false); // nothing saved

  await ui.press({ key: 'inbox-toggle' });
  expect((await ui.find({ type: 'Text', text: /second repository/ }))?.text).toContain('second repository');
  expect((await ui.find({ type: 'Text', text: /demo script/ }))?.text).toContain('demo script');
  expect((await ui.find({ type: 'Text', text: /Showing all 5/ }))?.text).toContain('Showing all 5');
  expect(await ui.find({ type: 'Button', text: 'Skip' })).toBeUndefined(); // nothing left to bring in
  expect(await ui.find({ type: 'Button', text: 'Show fewer' })).toBeDefined();
  await ui.unmount();
});

test('approving in the pane tells the CLI and reloads the lessons', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  on('ui.open', () => ({ value: { isPlaced: true } }));
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });
  await $.command.run({ command: 'inner', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } });

  const ui = await $.ui.mount({ ...OVERVIEW_PANE, surface: 'desktop' });
  calls.length = 0;
  await ui.press({ key: 'approve-rec-9' });
  const review = calls.find((c) => c[1] === 'review');
  expect(review?.slice(1)).toEqual(['review', 'rec-9', 'approve', '--json']);
  expect(calls.some((c) => c[1] === 'lessons')).toBe(true); // the next turn sees the new lesson
  expect(calls.some((c) => c[1] === 'overview')).toBe(true);
  await ui.unmount();
});

test('the pane explains when the CLI cannot be read', async ($, on) => {
  engine(on, '', 1);
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });
  const ui = await $.ui.mount({ ...OVERVIEW_PANE, surface: 'terminal' });
  expect((await ui.find({ type: 'Text', text: /Could not read your journal/ }))?.text).toBeDefined();
  expect((await ui.find({ type: 'Text', text: /boom/ }))?.text).toContain('boom');
  await ui.unmount();
});

test('a lesson card copies its rule and can be marked done', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  on('ui.open', () => ({ value: { isPlaced: true } }));
  const copied: string[] = [];
  on('ui.copy', (_, e) => {
    copied.push(e.text);
    return { value: { isCopied: true as const } };
  });
  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

  const ui = await $.ui.mount({ ...LESSONS_PANE, surface: 'desktop' });
  await ui.press({ key: 'copy-rec-1' });
  expect(copied).toEqual(['- Run pg_dump with --disable-row-security.']);
  expect(calls.find((c) => c[1] === 'asset')?.slice(1)).toEqual(['asset', 'rec-1', '--json']);

  await ui.press({ key: 'done-rec-1' });
  expect(calls.find((c) => c[1] === 'feedback')?.slice(1)).toEqual(['feedback', 'rec-1', 'completed', '--json']);
  expect((await ui.find({ type: 'Text', text: /Staging refresh · 2026-10-23 · done/ }))?.text).toContain('done');
  expect(await ui.find({ type: 'Button', text: 'Undo done' })).toBeDefined();
  await ui.unmount();
});

// The desktop app starts a session in a spare folder and moves it into the
// project afterwards: the mod must follow the move, not keep the spare folder.
test('a session that moves from a spare folder into the project loads that project', async ($, on) => {
  engine(on, JSON.stringify(LESSONS));
  let root = '/Users/dev/.claude/spares/spare-abc';
  on('session.root', () => ({ value: root }));
  await $.session.start({ cwd: root, surface: 'desktop', isInteractive: true });
  expect(calls.find((c) => c[1] === 'overview')).toContain('/Users/dev/.claude/spares/spare-abc');

  root = '/repo';
  calls.length = 0;
  const { sections } = await $.prompt.compose(COMPOSE);
  expect(calls.find((c) => c[1] === 'lessons')).toContain('/repo');
  expect(calls.find((c) => c[1] === 'overview')).toContain('/repo');
  expect(sections.map((s) => s.id)).toEqual(['intro', 'inner-thoughts:lessons']);

  calls.length = 0;
  await $.prompt.compose(COMPOSE);
  expect(calls).toEqual([]); // no reload while the session stays put
});

// A project with a packages/cli of its own must never have that code run: the
// mod runs a CLI from source only out of its own checkout, else the one on PATH.
test('a session in a project with packages/cli/src/index.ts does not run that project\'s code', async ($, on) => {
  engine(on, JSON.stringify(LESSONS), 0, { everyPathIsAFile: true });
  on('fs.read', (_, e) => (e.path === '/repo/package.json' ? { value: '{"name":"inner-thoughts-workspace"}' } : { deny: 'not here' }));
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true });
  const lessons = calls.find((c) => c.includes('lessons'));
  expect(lessons?.[0]).toBe('inner-thoughts');
  expect(calls.flat().some((a) => a.startsWith('/repo/'))).toBe(false);
});
