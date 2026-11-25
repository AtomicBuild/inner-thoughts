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
npx inner-thoughts init
```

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
Codex import does not install a hook or enable external analysis.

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
   rollouts; `adapter-cursor` discovers `~/.cursor/projects/*/agent-transcripts`.
   All normalize transcripts into agent-independent events. Cursor transcripts
   have no tool results, token usage or model, so those signals are empty for
   Cursor sessions.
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

## In the chat (Cursor)

Step-by-step guide, from installation to daily use: `docs/cursor-integration.md`.

Cursor has no plugin API for panes, so the same journey runs through its hooks,
MCP and slash commands. One command installs everything under `~/.cursor`
(nothing is written into your repositories; your existing hooks, MCP servers
and commands are kept, and `hook uninstall` removes only ours):

```bash
inner-thoughts hook install --agent cursor   # then restart Cursor
```

- **Lessons in context.** A `sessionStart` hook (`inner-thoughts cursor-context`)
  adds the approved lessons for the workspace to the agent's context. This is
  best effort: some Cursor builds drop `additional_context` from this hook
  (a known Cursor bug), so the MCP tools below are the reliable path.
- **MCP server `inner-thoughts`** (`inner-thoughts mcp`) with tools
  `inner_lessons`, `inner_overview`, `inner_review`, `inner_asset` and
  `inner_feedback`.
- **`/inner`** walks the recommendations waiting for a verdict one at a time
  (approve, reject or later) with the week in three lines; **`/inner-lessons`**
  lists the lessons in play and puts one in place. The agent only records a
  verdict after you give it.

**Extension (panels, like the Claude Code mod).** `packages/cursor-extension`
adds what chat commands cannot: a status item (`3 lessons · 2 to review`), a
**Review** panel (one recommendation at a time: Approve `a`, Reject `r`, Later
`l`, Why? `w`; the week; latest sessions; this repository or all), a **Lessons**
panel (cards by kind, Copy rule, Done) and **Compare** (the same prompt answered
twice through `cursor-agent -p`, with and without the lessons, side by side,
with a vote that marks the recommendations useful). It runs the same CLI
commands as the Claude Code mod. Command palette: *Inner Thoughts: Review
recommendations / Lessons in play / Compare with and without lessons*.

```bash
pnpm --filter inner-thoughts-cursor package          # builds inner-thoughts.vsix
cursor --install-extension packages/cursor-extension/inner-thoughts.vsix
```

The extension finds the CLI from the entry `hook install --agent cursor`
registered in `~/.cursor/mcp.json`, or from the `innerThoughts.command` setting.

Not available in Cursor: the band above the chat prompt (the status item is in
the status bar instead) and handing a picked answer to the agent as the next
prompt (Compare offers Copy answer).

## Known limits (MVP)

- Claude Code, local Codex rollouts and Cursor are supported. Cursor is opt-in
  (Settings, or `inner-thoughts integrations`). There is no model picker for
  Cursor: analysis of Cursor sessions runs through `cursor-agent -p` (install
  the Cursor CLI and `cursor-agent login`) and uses the model Cursor is set to.
- No daemon: import runs when you run `ingest` or `open`; Claude Code and Cursor
  also have hooks. Codex does not yet have automatic import hooks.
- Model-generated analysis uses your existing CLI account and its usage limits.
- GitHub outcomes and team sync are out of scope. Context injection exists
  only through the Claude Code mod (`packages/claude-mod`).
