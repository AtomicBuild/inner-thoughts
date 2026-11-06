# Inner Thoughts

An engineering journal generated from your coding-agent sessions. It reads the
transcripts Claude Code already keeps on your machine, extracts what went well,
where you lost time and what to do differently next time, and lets you turn an
approved suggestion into a guideline, project rule, skill or checklist.

Local-first: sessions live in a SQLite file under `~/.inner-thoughts/`. Nothing
leaves the machine unless you turn analysis on, and everything that is sent is
logged in `~/.inner-thoughts/outbound/`.

## Requirements

- Node 22.12+ or 24 (older 22.x crashes with `better-sqlite3`).
- Claude Code installed and logged in (`claude -p` is used for analysis by
  default) or `ANTHROPIC_API_KEY` with `runner: anthropic-api`.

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

To build the npm package: `pnpm --filter inner-thoughts bundle && cd packages/cli && npm pack`.

## How it works

1. `adapter-claude-code` discovers `~/.claude/projects/**/*.jsonl` (plus
   subagent transcripts) and normalizes them into agent-independent events.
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

- Claude Code only. Codex/Cursor adapters are planned; the data model is
  agent-independent.
- No daemon: analysis runs at `SessionEnd` (hook) or when you run `open`.
- Cost: roughly US$0.5 per complicated session with Sonnet as the strong model.
- GitHub outcomes, team sync and context injection are out of scope.
