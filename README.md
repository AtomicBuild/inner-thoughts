# Inner Thoughts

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
to `~/.claude/settings.json` and asks before writing it (a backup is kept),
asks for analysis consent, and imports your existing sessions.

```bash
inner-thoughts open        # import new sessions, start the local UI, open the browser
inner-thoughts status      # list captured sessions
inner-thoughts analyze <id-prefix> [--force] [--signals-only]
inner-thoughts reflect     # weekly reflection in the terminal
inner-thoughts work        # process the analysis queue
inner-thoughts hook status|install|uninstall
inner-thoughts config consent on|off | exclude <path>
```

## From this repository

```bash
pnpm install
pnpm test && pnpm typecheck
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
Codex import does not install a hook or enable external analysis. For automatic
local capture, run `inner-thoughts codex-setup` and configure the printed
`notify` command. See [the Codex integration](packages/codex-mod/README.md) for
turn capture and the bundled lesson/review skill.

Codex child threads are grouped with their parent when that parent is present.
SQLite catalog titles enrich rollouts, and newer database events extend older
rollouts without copying overlapping history. Tests, patches, and planning
are recognized across both formats. Unknown token usage is displayed as unknown.

### Generate journals and recommendations

Analysis automatically uses the provider that created each session: Claude Code
sessions run through `claude -p`; Codex sessions run through `codex exec`.
Each CLI reuses its existing login and resolves its own configured model. Inner
Thoughts does not collect API keys or offer model selection. Old `runner` and
`models` settings are ignored; the CLI config commands for them are removed.

1. Install the matching CLI and sign in using its normal login flow. It must be
   available on PATH or in its standard standalone installation directory
   (`~/.local/bin` on macOS/Linux). `CODEX_INSTALL_DIR` is also supported. For a different Codex
   account/config directory, set `CODEX_HOME` when starting the app;
   `ingest --codex-home` changes only the import location.
2. Enable external analysis in Settings (or `pnpm cli config consent on`).
3. Open a session and click **Analyze**, or run `pnpm cli analyze <id-prefix>`.
   Enabling consent alone does not queue previously imported sessions.
4. Review the journal, recommendations, and Patterns after analysis completes.
   Queued, running, and failed analyses are shown on the session page.

Codex uses [non-interactive structured output](https://learn.chatgpt.com/docs/non-interactive-mode),
a read-only sandbox, and an ephemeral session so analysis is not reimported.
Its user configuration is inherited; no model override is passed. Analysis runs
outside project directories, so project-local model overrides are not loaded.
Redacted prompts are logged locally. Token usage is recorded when reported;
unknown dollar costs remain unknown, and `codex-configured` identifies runs
where the CLI does not report the resolved model name. CLI account limits apply.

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
   corrections, tests, files touched), builds a compact digest, and asks the source CLI’s configured
   model for observations with evidence (event ids are validated), then a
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
- No daemon: import runs when you run `ingest` or `open`; Claude Code also has a
  `SessionEnd` hook. Codex supports opt-in local capture through `notify`.
- Model-generated analysis uses your existing CLI account and its usage limits.
- GitHub outcomes and team sync are out of scope. Every-request context
  injection exists through the Claude Code mod (`packages/claude-mod`). The
  Codex skill loads lessons when invoked and supports review and comparison
  in the conversation; it does not reproduce Claude's custom panes or band.
