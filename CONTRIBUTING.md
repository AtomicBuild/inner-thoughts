# Contributing to Inner Thoughts

Thanks for your interest in Inner Thoughts. Bug reports, fixes, new agent
adapters, prompt improvements and docs are all welcome.

Before you start, read this page and the [Code of Conduct](CODE_OF_CONDUCT.md).
To report a security problem, follow [SECURITY.md](SECURITY.md) instead of
opening a public issue.

## License of your contribution

Inner Thoughts uses the [Inner Thoughts License](LICENSE) (CC BY-NC-SA 4.0 plus
additional terms). By opening a pull request you agree to section 7 of the
license:

- your contribution is provided under the Inner Thoughts License;
- you give AtomicBuild a perpetual, worldwide, royalty-free license to use,
  change and sublicense your contribution, including for commercial purposes;
- you own the contribution, or you have the right to submit it under these terms.

Do not submit code copied from projects with an incompatible license. If you
reuse code from another project, say where it comes from in the pull request.

## Ways to contribute

- **Report a bug**: open an issue with the bug template. Include the version
  (`inner-thoughts --version`), your OS and Node version, and the steps to
  reproduce.
- **Suggest a feature**: open an issue with the feature template. Explain the
  problem first, then the idea.
- **Send a pull request**: for small fixes (typos, clear bugs) just open it.
  For bigger changes (a new adapter, a new screen, changes to the data model or
  to the prompts), open an issue first so we can agree on the approach before
  you spend time on it.

Issues labeled `good first issue` are a good place to start.

## Development setup

Requirements:

- Node 22.12+ or 24 (the repository pins Node 24 with [Volta](https://volta.sh)).
  Older 22.x versions crash with `better-sqlite3`.
- [pnpm](https://pnpm.io).
- For the Claude Code mod checks: the `claude` CLI on PATH.

```bash
git clone https://github.com/AtomicBuild/inner-thoughts.git
cd inner-thoughts
pnpm install
pnpm test && pnpm typecheck
```

Run the app from the checkout:

```bash
pnpm --filter @inner-thoughts/web build
pnpm cli open
```

Use `INNER_THOUGHTS_HOME` to keep your development store apart from your real
one, for example `INNER_THOUGHTS_HOME=/tmp/it-dev pnpm cli open`.
`CLAUDE_CONFIG_DIR` and `CODEX_HOME` change where sessions are read from.

## Repository layout

| Package | What it does |
| --- | --- |
| `packages/core` | Shared types and agent-independent events |
| `packages/adapter-claude-code` | Reads Claude Code transcripts |
| `packages/adapter-codex` | Reads Codex rollouts and SQLite history |
| `packages/redaction` | Removes secrets before anything is stored |
| `packages/store` | SQLite store and config under `~/.inner-thoughts/` |
| `packages/analysis` | Signals, digest, prompts and the CLI runners |
| `packages/server` | Local HTTP API |
| `packages/web` | Local web UI (React + Vite) |
| `packages/cli` | The `inner-thoughts` command and the npm package |
| `packages/claude-mod` | Claude Code plugin that brings lessons into the chat |

Design decisions are recorded in [`docs/adr/`](docs/adr/).

## Rules for changes

### Privacy first

Inner Thoughts reads private coding sessions, so privacy rules are strict:

- **Never commit real session data.** Test fixtures must be synthetic, written
  by hand or fully anonymized (no real paths, names, repositories, tokens or
  code from private projects).
- Anything stored must pass through `redaction` first. If you add a new
  source of text, add redaction tests for it.
- Nothing may leave the machine unless the user turned analysis on, and every
  outbound call must be logged in `~/.inner-thoughts/outbound/`.
- The app does not write into the user's repositories.
- No telemetry.

### Prompts

Prompts live in `packages/analysis/src/prompts/`. When you change the meaning
of a prompt, bump its `VERSION` so runs stay comparable in `analyzer_runs`.
In the pull request, explain the change and show before/after output on at
least one synthetic or anonymized session.

### Code

- TypeScript, ES modules. Keep `pnpm typecheck` clean.
- Add or update tests next to the code (`*.test.ts`). Tests run with Vitest.
- For changes in `packages/claude-mod`, also run `pnpm check:mod`.
- For UI changes, add a screenshot or a short video to the pull request.
- Keep pull requests focused: one change per pull request.
- Update the README (root and `packages/cli/README.md`) when you change a
  command, a flag, a config key or the default behavior.

### Commits and pull requests

- Commit messages: one line in English, imperative mood, describing the
  change (for example `Add Cursor adapter for chat history`).
- Open the pull request against the default branch and fill in the template.
- Make sure `pnpm test` and `pnpm typecheck` pass before asking for review.
- A maintainer will review it. We may ask for changes; please answer in the
  same pull request.

## Questions

For questions about the code, open an issue. For licensing or commercial
use, contact amit@atomicbuild.com.
