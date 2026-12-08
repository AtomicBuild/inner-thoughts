<div align="center">

# 🧠 Inner Thoughts

**An engineering journal written from your coding-agent sessions.**

Inner Thoughts reads the transcripts Claude Code and Codex already keep on your machine,
tells you what went well, where you lost time and what to do differently,
and turns the lessons you approve into rules your agent follows next time.

**[atomicbuild.com/innerthoughts](https://atomicbuild.com/innerthoughts)**

[![npm](https://img.shields.io/npm/v/inner-thoughts?color=cb3837&logo=npm)](https://www.npmjs.com/package/inner-thoughts)
[![node](https://img.shields.io/node/v/inner-thoughts?color=339933&logo=node.js&logoColor=white)](https://nodejs.org)
[![license](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0%20%2B%20terms-blue)](./LICENSE)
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
2. Shows the `SessionEnd` hook it wants to add to `~/.claude/settings.json`, and writes it only if you say yes (the original is backed up once; a file that is not valid JSON is left untouched). With the hook, every Claude Code session is imported and analyzed when it ends.
3. Asks for **analysis consent** (off by default, see [Privacy](#-privacy)).
4. Imports the sessions already on your machine.
5. With consent on, asks how much history to analyze now: real time only, or the last 7, 14 or 30 days.
   Each option shows how many sessions it covers and what it uses, as a share of what you used in
   Claude Code in that period (plan limits are not published) and in dollars at API prices.

> [!TIP]
> Prefer the global install over `npx`. The hook and the Claude Code mod call the `inner-thoughts`
> binary later, and the `npx` cache can be cleaned at any time.

## 📋 Requirements

- **Node.js 22.12+** (or 24). Older 22.x versions crash with `better-sqlite3`.
- Sessions from **Claude Code** (`~/.claude/projects/`) and/or **Codex** (`~/.codex/sessions/`).
- For journals and recommendations: the CLI of the agent that created the session, installed and logged in
  (`claude` for Claude Code sessions, `codex` for Codex sessions). Inner Thoughts reuses that login.
  No API keys are collected. Claude analysis runs on `sonnet` by default (see [Usage and cost](#-usage-and-cost));
  Codex uses its own configured model.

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
| `inner-thoughts init` | Set up the store, the Claude Code hook and analysis consent. `-y` accepts the defaults, `--consent on\|off`, `--no-hook`, `--backfill 0\|7\|14\|30`. Without a terminal it asks nothing: the hook needs `-y` and a backfill needs `--backfill`. |
| `inner-thoughts open` | Import new sessions, start the local UI and open the browser. `--port <n>`, `--no-browser`, `--no-ingest`. |
| `inner-thoughts ingest` | Import new or changed sessions. `--agent claude-code\|codex\|all`, `--codex-home <dir>`, `--exclude <path...>`, `--no-analyze`. |
| `inner-thoughts status` | List captured sessions with messages, tool calls, errors and tokens. |
| `inner-thoughts analyze <id>` | Analyze one session (an id prefix is enough) and print its journal. `--force`, `--signals-only`. |
| `inner-thoughts work` | Process the analysis queue until it is empty; it pauses after a failure. `--retry-failed` requeues failed analyses. |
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
  A lesson you approve during a conversation applies from your next one.
- **`/inner`** opens the Learning Inbox: three recommendations at a time with Approve, Reject and Skip.
- **`/inner-lessons`** lists the lessons in play, with **Copy rule** for each one.
- **`/inner-compare <prompt>`** answers the same prompt with and without the lessons, side by side, and lets you vote.

The mod comes with the package. Install the package globally first (the mod calls the `inner-thoughts`
binary), then load the mod in a session:

```bash
claude --plugin-dir "$(npm root -g)/inner-thoughts/claude-mod"
```

To load it in every session (and in the desktop app), add the same folder to `CLAUDE_CODE_PLUGIN_DIRS`
in the `env` block of `~/.claude/settings.json`. Run `echo "$(npm root -g)/inner-thoughts/claude-mod"`
to get the full path.

## 🔒 Privacy

- **Local by default.** Sessions, journals and settings live in `~/.inner-thoughts/` (SQLite). There is no server and no telemetry.
- **Secrets are redacted** (API keys, tokens, private keys, passwords in URLs…) before anything is stored.
- **Internal reasoning is never imported**, only messages, tool calls and tool results.
- **Analysis is opt-in.** With consent on, a redacted digest of each session goes to the model through
  your own `claude` or `codex` CLI login. Every prompt sent is logged in `~/.inner-thoughts/outbound/`.
- **Exclude repositories** you never want imported: `inner-thoughts config exclude /path/to/repo`.

## 💰 Usage and cost

Each analyzed session takes two model calls (observations, then journal). Trivial sessions are skipped.

- **Claude subscription (Pro/Max):** nothing is billed apart. Analysis uses the same limits as your
  interactive Claude Code, including the 5-hour windows.
- **`ANTHROPIC_API_KEY` set:** billed to that API account.
- **Codex:** uses your Codex plan; Codex does not report cost.

On `sonnet` it is about **US$ 0.07 per session** at API prices (range US$ 0.04 to 0.12). In real time this is
a small share of each session. A backfill of 7, 14 or 30 days spends it all at once, so `init` shows the
estimate before you choose, and it is better to run it when you are not working.

To change the model, set `claudeModel` in `~/.inner-thoughts/config.json` (any alias or model ID the
`claude` CLI accepts, or `"default"` for your CLI's own model). Opus or Fable cost 2x to 5x more.

```json
{ "claudeModel": "sonnet" }
```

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
- Codex sessions are imported when you run `open` or `ingest`; there is no automatic hook for Codex yet.
- Analysis uses your CLI account and counts against its usage limits (see [Usage and cost](#-usage-and-cost)).

## 📄 License

Copyright (c) 2026 AtomicBuild. Open source code under the Inner Thoughts License: [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) plus a few additional terms (full text in [LICENSE](./LICENSE)).

- ✅ Free to use, also at your company and on your work projects. What you produce with it (journals, rules, skills) is yours.
- ✅ You can read, change and share the code. Forks must keep the "Inner Thoughts" name, stay free of charge and use the same license.
- 🚫 You can't sell it, repackage it as a product, or offer it as a paid service.
- 🤝 For commercial integration, contact amit@atomicbuild.com.

Source code, issues and contribution guide: [github.com/AtomicBuild/inner-thoughts](https://github.com/AtomicBuild/inner-thoughts).

Bundled third-party code keeps its own licenses, listed in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
