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
- For model-generated analysis: Claude Code installed and logged in (`claude -p`
  is used by default) or `ANTHROPIC_API_KEY` with `runner: anthropic-api`.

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
inner-thoughts config consent on|off | runner claude-cli|anthropic-api | exclude <path> | model-small <m> | model-strong <m>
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
Codex import does not install a hook or enable external analysis. Model-generated
journals still use the existing Claude CLI / Anthropic API runners.

To build the npm package: `pnpm --filter inner-thoughts bundle && cd packages/cli && npm pack`.

## How it works

1. `adapter-claude-code` discovers `~/.claude/projects/**/*.jsonl` (plus
   subagent transcripts); `adapter-codex` discovers active and archived Codex
   rollouts. Both normalize transcripts into agent-independent events.
2. `redaction` strips secrets before anything is stored.
3. `analysis` computes deterministic signals (errors, retries, user
   corrections, tests, files touched), builds a compact digest, asks a small
   model for observations with evidence (event ids are validated), and a
   stronger model for the journal entry and recommendations when the session
   was complicated.
4. `server` + `web` serve the journal: evidence links, inline editing,
   feedback, approval → asset text to copy. The app never writes into your
   repositories.

Prompts are versioned in `packages/analysis/src/prompts/`; every run is
recorded in `analyzer_runs` with model and cost.

## Known limits (MVP)

- Claude Code and local Codex rollouts are supported. The Cursor adapter is planned.
- No daemon: import runs when you run `ingest` or `open`; Claude Code also has a
  `SessionEnd` hook. Codex does not yet have automatic import hooks.
- Cost: roughly US$0.5 per complicated session with Sonnet as the strong model.
- GitHub outcomes, team sync and context injection are out of scope.
