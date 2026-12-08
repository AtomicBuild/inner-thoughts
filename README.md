# Inner Thoughts

[![npm](https://img.shields.io/npm/v/inner-thoughts?color=cb3837&logo=npm)](https://www.npmjs.com/package/inner-thoughts)
[![license](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0%20%2B%20terms-blue)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

An engineering journal generated from your coding-agent sessions. It reads the
transcripts Claude Code and Codex already keep on your machine, extracts what went well,
where you lost time and what to do differently next time, and lets you turn an
approved suggestion into a guideline, project rule, skill or checklist.

Local-first: sessions live in a SQLite file under `~/.inner-thoughts/`. Nothing
leaves the machine unless you turn analysis on, and everything that is sent is
logged in `~/.inner-thoughts/outbound/`.

## Requirements

- Node 22.12+ or 24 (older 22.x crashes with `better-sqlite3`).
- Local Claude Code or Codex session files for importing and browsing.
- For model-generated analysis: the session provider’s CLI installed on PATH
  and already logged in (`claude` for Claude Code, `codex` for Codex).

## Install

```bash
npm install -g inner-thoughts
inner-thoughts init
```

The user guide published to npm is [packages/cli/README.md](packages/cli/README.md).

`init` creates `~/.inner-thoughts/`, shows the `SessionEnd` hook it wants to add
to `~/.claude/settings.json` and asks before writing it (the original file is
backed up once, and a file that is not valid JSON is left untouched), asks for
analysis consent, and imports your existing sessions. With consent on, it asks
how much of your history to analyze now (see [Usage and cost](#usage-and-cost)).
Without a terminal (a script, CI) it asks nothing: the hook needs `--yes` and a
backfill needs `--backfill <days>`.

```bash
inner-thoughts open        # import new sessions, start the local UI, open the browser
inner-thoughts status      # list captured sessions
inner-thoughts analyze <id-prefix> [--force] [--signals-only]
inner-thoughts reflect     # weekly reflection in the terminal
inner-thoughts work        # process the analysis queue (--retry-failed requeues failed ones)
inner-thoughts hook status|install|uninstall
inner-thoughts config consent on|off | exclude <path>
```

## From this repository

```bash
pnpm install
pnpm test && pnpm typecheck
pnpm check:mod          # the Claude Code mod: validate (types included) and its own tests
pnpm --filter @inner-thoughts/web build
pnpm cli open
```

`INNER_THOUGHTS_HOME` points the store somewhere else (useful for tests);
`CLAUDE_CONFIG_DIR` changes where sessions and `settings.json` are read from.

### Import Codex sessions

`pnpm cli open` imports both Claude Code and Codex sessions. Codex rollouts are
read recursively from `~/.codex/sessions/` and `~/.codex/archived_sessions/`, or
from the corresponding directories under `CODEX_HOME` when set.
Newer Codex versions migrate older transcripts into SQLite. The importer also
reads the `state_*.sqlite` session catalog and `thread_history_*.sqlite` message
history in that directory, using read-only connections. A session found in both
formats is imported once. Only sessions still listed in the catalog are imported
from SQLite; orphaned history from deleted sessions is skipped.

To import only Codex sessions without queuing analysis:

```bash
pnpm cli ingest --agent codex --no-analyze
```

Use `--codex-home /path/to/codex-home` for another Codex data directory.
`--agent claude-code` selects only Claude; `--agent all` selects both.
`--base-dir` still selects a custom Claude projects directory and defaults to
Claude-only imports unless `--agent` is supplied.

Repeat the import (or restart `pnpm cli open`) to pick up new sessions and changes.
Unchanged files and database histories are skipped. Messages, tool calls and
results are imported; internal reasoning is excluded and secrets are redacted
before storage. Token counts are imported when available in transcript files;
database-only histories do not include detailed input/output token usage.
Codex import does not install hooks or enable external analysis. For automatic
capture, session-end analysis, and approved lessons before each user turn, run
`inner-thoughts init --agent codex`. See [the Codex integration](packages/codex-mod/README.md)
for hook management, the legacy `notify` fallback, and the lesson/review skill.

Codex child threads are grouped with their parent when that parent is present.
SQLite catalog titles enrich rollouts, and newer database events extend older
rollouts without copying overlapping history. Tests, patches, and planning
are recognized across both formats. Unknown token usage is displayed as unknown.

### Generate journals and recommendations

Analysis automatically uses the provider that created each session: Claude Code
sessions run through `claude -p`; Codex sessions run through `codex exec`.
Each CLI reuses its existing login; Inner Thoughts does not collect API keys.
Claude Code analysis pins a model alias (`claudeModel`, default `sonnet`, see
[Usage and cost](#usage-and-cost)); Codex resolves its own configured model.
Old `runner` and `models` settings are ignored.

The local server only answers requests addressed to `127.0.0.1:<port>` or
`localhost:<port>`, so other web pages cannot read the journal or change consent.

1. Install the matching CLI and sign in using its normal login flow. It must be
   available on PATH or in its standard standalone installation directory
   (`~/.local/bin` on macOS/Linux). `CODEX_INSTALL_DIR` is also supported. For a different Codex
   account/config directory, set `CODEX_HOME` when starting the app;
   `ingest --codex-home` changes only the import location.
2. Enable external analysis in Settings (or `pnpm cli config consent on`).
3. Open a session and click **Analyze**, or run `pnpm cli analyze <id-prefix>`.
   Nothing is queued while consent is off. Turning it on starts the automatic
   queue from that moment (`analyzeSince` in `config.json`): only sessions that
   end afterwards are analyzed on their own. Past sessions are analyzed only when
   you ask, with `init --backfill <days>`, **Analyze**, or `analyze <id>`.
4. Review the journal and recommendations after analysis completes.
   Queued, running, and failed analyses are shown on the session page. A failed
   analysis is retried up to three times; after a failure (often a usage limit)
   the queue pauses instead of failing the remaining sessions.

Re-analyzing a session keeps the approval and feedback of recommendations whose
action is unchanged; edits to the entry's text are replaced. Sessions still being
written are not queued until they end (or are idle for 10 minutes).

Codex uses [non-interactive structured output](https://learn.chatgpt.com/docs/non-interactive-mode),
a read-only sandbox, and an ephemeral session so analysis is not reimported.
Its user configuration is inherited; no model override is passed. Analysis runs
outside project directories, so project-local model overrides are not loaded.
Redacted prompts are logged locally. Token usage is recorded when reported;
unknown dollar costs remain unknown, and `codex-configured` identifies runs
where the CLI does not report the resolved model name. CLI account limits apply.

### Usage and cost

Analysis is two model calls per session (observations, then journal). Trivial
sessions (few tool calls, no errors, corrections or edits) are skipped without
a model call.

**Who pays.** Calls go through the provider's CLI with its existing login:

- Signed in with a Claude subscription (Pro/Max): nothing is billed separately.
  Analysis draws from the same usage limits as interactive Claude Code, including
  the 5-hour windows.
- With `ANTHROPIC_API_KEY` set in the environment that runs Inner Thoughts:
  billed to that API account.

The `cost_usd` recorded in `analyzer_runs` is the `total_cost_usd` the Claude CLI
reports: the API-price equivalent of the tokens used, not a charge. Codex does
not report cost.

**Per session.** Estimated at about **US$ 0.07 per session** with `sonnet`
(range US$ 0.04 to 0.12). The measurement behind this figure is not yet recorded
in the repository; the earlier pilot in `docs/pilot-baseline.md` (prompts v1,
Haiku 4.5 and Sonnet 5) averaged US$ 0.27, and long sessions cost more because
the digest grows with them. Estimates for a backfill (pilot volume; scale by
your own session count):

| Window  | Sessions | Estimated cost |
| ------- | -------- | -------------- |
| 7 days  | ~21      | ~US$ 1.50      |
| 14 days | ~41      | ~US$ 3         |
| 30 days | ~69      | ~US$ 5         |

On the pilot this was about 0.3% of the API-equivalent usage of the same
Claude Code sessions. For lighter use (shorter sessions on Sonnet) expect a few
percent. A backfill spends it all at once, in one 5-hour window, so run it when
you are not working.

**Backfill on install.** With consent on, `init` imports every session and then
asks what to analyze now, with an estimate built from your own history:

```
   0) Real time only: each new session as it ends (~0.6% of an average session, ~US$ 0.07 each)
   7) Last 7 days: 60 sessions, ~0.8% of your usage in that period (~US$ 4.20)
  14) Last 14 days: 93 sessions, ~0.6% of your usage in that period (~US$ 6.51)
  30) Last 30 days: 237 sessions, ~0.5% of your usage in that period (~US$ 16.59)
```

The percentage is the analysis cost divided by the API-price equivalent of your
Claude Code sessions in the same window (from the token usage in the
transcripts). Plan limits are not published, so it is relative to your own
usage, not to the plan. Counts skip trivial and already analyzed sessions;
Codex sessions are listed apart because they use the Codex plan. The default is
`autoAnalyzeDays` (7); `--backfill 0|7|14|30` answers without asking. Your
answer is the whole backfill: analyses queued earlier are cancelled first, and
afterwards only sessions that end after `init` are queued on their own. Older
sessions can still be analyzed one by one from the UI or with `analyze <id>`.

**Model.** Claude analysis runs `claude -p --safe-mode --model <claudeModel>` in
an empty directory, so the cost does not depend on your interactive default (Opus
or Fable would cost 2x to 5x more) and your `CLAUDE.md` files, hooks, plugins and
MCP servers are not loaded into analysis calls. With `"default"` the backfill
estimate still assumes Sonnet.
Set it in `~/.inner-thoughts/config.json`:

```json
{ "claudeModel": "sonnet" }
```

Any alias or model ID the CLI accepts works (`haiku` is cheaper, but its analysis
quality was not measured). `"default"` uses the CLI's configured model.

To open the UI without importing or queuing new sessions:

```bash
pnpm cli open --no-ingest
```

To build the npm package: `pnpm --filter inner-thoughts bundle && cd packages/cli && npm pack`.

## How it works

1. `adapter-claude-code` discovers `~/.claude/projects/**/*.jsonl` (plus
   subagent transcripts); `adapter-codex` discovers active and archived Codex
   rollouts. Both normalize transcripts into agent-independent events.
2. `redaction` strips secrets before anything is stored.
3. `analysis` computes deterministic signals (errors, retries, user
   corrections, tests, files touched), builds a compact digest, and asks the source CLI's
   model (pinned for Claude, see `claudeModel`) for observations with evidence (event ids are validated), then a
   journal entry and recommendations.
4. `server` + `web` serve the journal: evidence links, inline editing,
   feedback, approval → asset text to copy. The app never writes into your
   repositories.

Prompts are versioned in `packages/analysis/src/prompts/`; every run is
recorded in `analyzer_runs` with model, token usage, and cost when reported.

## In the chat (Claude Code mod)

`packages/claude-mod` is a Claude Code plugin that applies the approved
lessons to every turn of a session in that repository, shows a band above the
prompt saying which ones are in play, and adds `/inner-compare <prompt>`: the
same prompt answered with and without the lessons, side by side, with a vote
that feeds back into the journal. See `packages/claude-mod/README.md`.

```bash
claude --plugin-dir /path/to/inner-thoughts/packages/claude-mod
```

## Known limits (MVP)

- Claude Code and local Codex rollouts are supported. The Cursor adapter is planned.
- No daemon: import runs when you run `ingest` or `open`; installed Claude Code
  and Codex hooks also capture sessions and start background analysis with consent.
- Model-generated analysis uses your existing CLI account and its usage limits.
- GitHub outcomes and team sync are out of scope. Context injection exists
  only through the Claude Code mod (`packages/claude-mod`).

## Contributing

Inner Thoughts is open to contributions: bug reports, new agent adapters
(Cursor is the next one), prompt improvements, docs. Read
[CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request, and follow
the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security problem, see
[SECURITY.md](SECURITY.md) and do not open a public issue.

## License

Copyright (c) 2026 AtomicBuild. The source code is open under the
[Inner Thoughts License](LICENSE): the
[Creative Commons BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)
license plus a few additional terms that protect the project.

In short:

- **You can** use it for free, also at your company and on your work projects,
  read the code, change it and share your changes.
- **What you produce is yours**: journals, recommendations, rules, skills and
  checklists generated by Inner Thoughts have no restriction.
- **You can't** sell it, repackage it as a product, or offer it as a paid
  service (hosted analysis, subscription, usage-based billing).
- **Forks and derivatives** must keep the "Inner Thoughts" name and
  attribution, stay free of charge (donations are fine) and use this same
  license.
- **Commercial integration** into a paid product or service needs a separate
  written agreement: contact amit@atomicbuild.com.
- **Contributions** are accepted under this license, and you give AtomicBuild
  the right to use them, including commercially (section 7 of the license).

This summary is not the license; the full text in [LICENSE](LICENSE) is what
applies. Because of the non-commercial and share-alike terms, this is not an
OSI-approved open source license. Third-party dependencies keep their own
licenses.
