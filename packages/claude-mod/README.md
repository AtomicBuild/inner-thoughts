# Inner Thoughts for Claude Code (mod)

A Claude Code plugin of function hooks. It brings the journal into the chat,
so the developer never has to open the Inner Thoughts UI to benefit from it.

What it does:

- **Lessons in every turn.** On session start it runs
  `inner-thoughts lessons --repo <cwd> --json` and appends the approved
  recommendations (plus personal guidelines) as the last section of the
  system prompt. The model is asked to say, in one line, when a lesson changed
  what it did ("Applying an Inner Thoughts lesson from session 1b4ebdf5: …").
- **A band above the prompt** that says how many lessons from how many past
  sessions are in play, with the list one click away. Costs no tokens.
- **`/inner-compare <prompt>`** answers the prompt twice with the same model
  and the same base system prompt: A without the lessons, B with them. Both
  answers open side by side in a pane with a vote. A vote for B marks those
  recommendations `useful` in the journal; every vote is appended to
  `~/.inner-thoughts/compare-votes.jsonl`. After the vote the pane offers to
  hand the picked answer to the agent: **Run this plan** submits it as the next
  prompt (with a note that it was drafted without looking at the code), **Put
  in prompt box** lets you edit it first. A vote for "about the same" uses B.
  Two tool-less completions, so a few cents per comparison.
- **`/inner`** opens the **Learning Inbox** pane, so the day-to-day never
  needs the web UI. It is a triage view, not a report: a focus view of three
  recommendations, each with **Approve**, **Reject**, **Skip** (back of the
  queue, so the next hidden one comes in) and **Expand lesson** (the reason
  behind it). The hotkeys `a`, `r`, `s` and `e` act on the first card.
  **Show all** lists every recommendation, **Show fewer** goes back to three.
  Approving reloads the lessons, so the band and your next conversation use it (a conversation keeps the system prompt it started with). Below it, one sentence on the week
  and **Open dashboard**, which opens the web UI (needs `inner-thoughts open`
  running) for trends, friction by root cause and full conversations. A scope
  toggle shows this repository or all of them. The band says how many are
  waiting, with a **Review** button. Data comes from
  `inner-thoughts overview --json`; verdicts go through
  `inner-thoughts review <id> approve|reject`.
- **`/inner-lessons`** reloads the lessons, answers with a short summary
  (how many, from how many sessions, how many per kind) and opens the
  **Inner Thoughts · lessons** pane: one card per lesson, grouped by kind, so a
  long list scrolls instead of flooding the transcript. Each approved card has
  **Copy rule**, which puts the snippet for CLAUDE.md, a skill or a checklist
  on the clipboard (`inner-thoughts asset <id>`), and **Done**, which records
  that it was put in place (`inner-thoughts feedback <id> completed`).

Nothing is written into the repository. The band, the panes and the injection
cost no extra tokens; the only extra cost is an explicit `/inner-compare`.

## Install

The mod comes with the npm package. Install it globally
(`npm install -g inner-thoughts`), then, from a session in any project:

```bash
claude --plugin-dir "$(npm root -g)/inner-thoughts/claude-mod"
```

or set `CLAUDE_CODE_PLUGIN_DIRS` to that folder in `~/.claude/settings.json`
(`env` block) to load it in every session and in the desktop app. The
`inner-thoughts` CLI must be on PATH.
When the mod is loaded from a checkout of this repository (with `pnpm install`
done), it runs that checkout's CLI from source with its own `tsx`. It never
runs code from the project a session is opened in.

Options (`/config` → the plugin's rows, or `pluginConfigs["inner-thoughts"]`):

| Option | Default | Meaning |
|---|---|---|
| `command` | `inner-thoughts` | Command that runs the CLI |
| `includePending` | `false` | Also inject recommendations not reviewed yet |
| `model` | `sonnet` | Model alias for `/inner-compare` |

## Develop

```bash
claude plugin validate packages/claude-mod
claude plugin test packages/claude-mod
```

Use the same Claude Code build the session runs (the desktop app bundles its
own under `~/Library/Application Support/Claude/claude-code/<version>/`).
