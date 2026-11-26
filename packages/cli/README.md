<div align="center">

# 🧠 Inner Thoughts

**An engineering journal written from your coding-agent sessions.**

Inner Thoughts reads the transcripts Claude Code and Codex already keep on your machine,
tells you what went well, where you lost time and what to do differently,
and turns the lessons you approve into rules your agent follows next time.

[![npm](https://img.shields.io/npm/v/inner-thoughts?color=cb3837&logo=npm)](https://www.npmjs.com/package/inner-thoughts)
[![node](https://img.shields.io/node/v/inner-thoughts?color=339933&logo=node.js&logoColor=white)](https://nodejs.org)
[![license](https://img.shields.io/npm/l/inner-thoughts?color=blue)](./LICENSE)
![local-first](https://img.shields.io/badge/data-local--first-6f42c1)

</div>

---

## ✨ What you get

| | |
|---|---|
| 📓 **A journal per session** | Task, what went well, what caused friction, what to improve and one lesson worth keeping. Every finding links to the exact messages that support it. |
| 🔁 **Recommendations you approve** | Each lesson becomes a proposal: a personal guideline, a project rule (`CLAUDE.md` / `AGENTS.md`), a skill or a checklist. You approve, reject or skip. |
| 📈 **A dashboard that answers "am I getting better?"** | Corrections per session, friction per session, friction by root cause (you, the agent or the environment), and how often the lessons were applied. |
| 💬 **Lessons back in the chat** | With the Claude Code mod, approved lessons are added to every new session in that repository, and `/inner-compare` shows the same prompt answered with and without them. |
| 🔒 **Local-first** | Everything lives in a SQLite file in `~/.inner-thoughts/`. Secrets are redacted before storage. Nothing is sent anywhere unless you turn analysis on. |

## 🚀 Quick start

```bash
npm install -g inner-thoughts
inner-thoughts init
inner-thoughts open
```

That's it. `open` imports new sessions and opens the journal at <http://127.0.0.1:4747>.

What `init` does, asking before each step:

1. Creates `~/.inner-thoughts/`.
2. Shows the Claude Code and Codex hooks it wants to install, and writes them only if you say yes (backups are kept). Use `--agent claude-code` or `--agent codex` for one provider. Trust Codex hooks through `/hooks` in Codex. Installed hooks import sessions and queue analysis on session end with consent.
3. Asks for **analysis consent** (off by default, see [Privacy](#-privacy)).
4. Imports the sessions already on your machine.

> [!TIP]
> Prefer the global install over `npx`. The hook and the Claude Code mod call the `inner-thoughts`
> binary later, and the `npx` cache can be cleaned at any time.

## 📋 Requirements

- **Node.js 22.12+** (or 24). Older 22.x versions crash with `better-sqlite3`.
- Sessions from **Claude Code** (`~/.claude/projects/`) and/or **Codex** (`~/.codex/sessions/`).
- For journals and recommendations: the CLI of the agent that created the session, installed and logged in
  (`claude` for Claude Code sessions, `codex` for Codex sessions). Inner Thoughts reuses that login.
  Claude uses `claudeModel` (default `sonnet`; `"default"` inherits its CLI model),
  including CLI comparisons. Codex uses its CLI-configured model. No API keys are collected.

## 🔄 How it works

```
 Claude Code / Codex transcripts           ~/.inner-thoughts/data.db
 ───────────────────────────────           ─────────────────────────
  ~/.claude/projects/**/*.jsonl   ──┐
  ~/.codex/sessions/**             ├─► import ─► redact secrets ─► sessions + events
  ~/.codex/*.sqlite               ──┘                                    │
                                                                         ▼
                                              signals (errors, retries, corrections, tests)
                                                                         │
                                              with consent: claude -p / codex exec
                                                                         ▼
                                     observations ─► journal entry ─► recommendations
                                                                         │
                                       you approve ◄─────────────────────┘
                                             │
                    ┌────────────────────────┼──────────────────────────┐
                    ▼                        ▼                          ▼
             web journal & dashboard   asset to copy (rule,      lessons injected into
             (inner-thoughts open)     skill, checklist)         Claude Code (mod)
```

The app never writes into your repositories. Turning a lesson into a `CLAUDE.md` rule or a skill
gives you the text to copy; where it goes is up to you.

## 🛠️ Commands

For Codex, `inner-thoughts codex-setup` previews the lifecycle-hook configuration
and bundled skill location. Copy the skill to your project's
`.agents/skills/inner-thoughts` and invoke `$inner-thoughts` to apply approved
lessons or review recommendations. Install hooks with `init --agent codex` or
`hook install --agent codex`, then review them with `/hooks` in Codex.
Hooks load approved lessons before each user turn, capture turns locally, and
queue analysis at session end with consent. `inner-thoughts compare "question" --agent codex
--repo /project --json` compares two drafts using existing analysis consent.
The skill supports review and voting in chat; Claude's custom panes and
every-model-request prompt injection remain Claude-specific. Codex refreshes
lessons at session start/compaction and before each user turn instead.

| Command | What it does |
|---|---|
| `inner-thoughts init` | Set up the store, agent hooks and analysis consent. `--agent claude-code\|codex\|all`, `-y`, `--consent on\|off`, `--no-hook`. |
| `inner-thoughts open` | Import new sessions, start the local UI and open the browser. `--port <n>`, `--no-browser`, `--no-ingest`. |
| `inner-thoughts ingest` | Import new or changed sessions. `--agent claude-code\|codex\|all`, `--codex-home <dir>`, `--exclude <path...>`, `--no-analyze`. |
| `inner-thoughts status` | List captured sessions with messages, tool calls, errors and tokens. |
| `inner-thoughts analyze <id>` | Analyze one session (an id prefix is enough) and print its journal. `--force`, `--signals-only`. |
| `inner-thoughts work` | Process the analysis queue until it is empty. |
| `inner-thoughts overview` | Recommendations to review, the week and recent sessions. `--repo <path>`, `--scope repo\|all`, `--json`. |
| `inner-thoughts reflect` | Weekly reflection in the terminal. `--weeks-ago <n>`. |
| `inner-thoughts lessons` | Approved lessons for a repository. `--repo <path>`, `--include-pending`, `--json`. |
| `inner-thoughts review <id> <verdict>` | `approve`, `reject` or `pending` for a recommendation. |
| `inner-thoughts asset <id>` | Print the snippet an approved recommendation turns into. |
| `inner-thoughts feedback <id> <value>` | Record what came of it: `useful`, `incorrect`, `completed` or `none`. |
| `inner-thoughts hook status\|install\|uninstall` | Manage hooks with `--agent claude-code\|codex\|all` (default: Claude Code). |
| `inner-thoughts config` | Show settings, or change them: `consent on\|off`, `exclude <path>`, `unexclude <path>`. |

Run `inner-thoughts <command> --help` for every option.

## 🧭 A typical week

```bash
# Monday: what happened last week?
inner-thoughts reflect --weeks-ago 1

# Any time: review what the analysis proposed
inner-thoughts open                      # or, in Claude Code: /inner

# Approve one and copy it into the project
inner-thoughts review 3f9a approve
inner-thoughts asset 3f9a >> CLAUDE.md

# A few days later: did it help?
inner-thoughts feedback 3f9a useful
```

## 💬 In the chat: the Claude Code mod

The Inner Thoughts mod for Claude Code brings the journal into the session, so you rarely need the web UI:

- **Lessons in every turn.** Approved recommendations for the repository (plus your personal guidelines)
  are added to the system prompt when a session starts. The agent says in one line when a lesson changed what it did.
- **`/inner`** opens the Learning Inbox: three recommendations at a time with Approve, Reject and Skip.
- **`/inner-lessons`** lists the lessons in play, with **Copy rule** for each one.
- **`/inner-compare <prompt>`** answers the same prompt with and without the lessons, side by side, and lets you vote.

Load it from a checkout of the repository:

```bash
claude --plugin-dir /path/to/inner-thoughts/packages/claude-mod
```

The mod calls the `inner-thoughts` binary, so install the package globally first.

## 🔒 Privacy

- **Local by default.** Sessions, journals and settings live in `~/.inner-thoughts/` (SQLite). There is no server and no telemetry.
- **Secrets are redacted** (API keys, tokens, private keys, passwords in URLs…) before anything is stored.
- **Internal reasoning is never imported**, only messages, tool calls and tool results.
- **Analysis is opt-in.** With consent on, a redacted digest of each session goes to the model through
  your own `claude` or `codex` CLI login. Every prompt sent is logged in `~/.inner-thoughts/outbound/`.
- **Exclude repositories** you never want imported: `inner-thoughts config exclude /path/to/repo`.

## ⚙️ Configuration

| Environment variable | Default | Meaning |
|---|---|---|
| `INNER_THOUGHTS_HOME` | `~/.inner-thoughts` | Where the database, settings and logs live. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Where Claude Code sessions and `settings.json` are read from. |
| `CODEX_HOME` | `~/.codex` | Where Codex sessions are read from, and the Codex account used for analysis. |

## 🧹 Uninstall

```bash
inner-thoughts hook uninstall --agent all  # remove installed Claude Code and Codex hooks
npm uninstall -g inner-thoughts
rm -rf ~/.inner-thoughts          # optional: delete the journal and all imported sessions
```

## ⚠️ Known limits

- Claude Code and Codex are supported. Cursor is planned.
- Codex automatic capture and lesson loading require installed, trusted lifecycle hooks; older versions can use the legacy notify fallback for capture and analysis.
- Analysis uses your CLI account and counts against its usage limits.
- Subscription logins consume plan usage, not a separate Inner Thoughts bill. API-key logins follow provider API billing. Dollar estimates are usage equivalents, not an additional Inner Thoughts fee.
- Real-time-only setup and personalized usage estimates are not yet implemented for either provider; setup queues the last seven days by default.

## 📄 License

[MIT](./LICENSE). Bundled third-party code is listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
