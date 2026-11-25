# Cursor integration

How to set up Inner Thoughts for Cursor and use it day to day, from installation to review.

Inner Thoughts reads the sessions Cursor already keeps on your machine, analyzes them into a journal of lessons and recommendations, and brings them back into Cursor chats, so the lessons you approve are applied the next time you work in the same repository.

## What you get

| Piece | What it does | Where it lives |
|---|---|---|
| **Session import** | Reads Cursor sessions into the local store | `~/.inner-thoughts/data.db` |
| **Analysis** | Turns sessions into a journal and recommendations, using `cursor-agent` | runs locally |
| **Hooks** | `stop` imports the session when a chat ends; `sessionStart` adds approved lessons to new chats | `~/.cursor/hooks.json` |
| **MCP server** | Lets the Cursor agent read lessons and record verdicts | `~/.cursor/mcp.json` |
| **Slash commands** | `/inner` and `/inner-lessons` | `~/.cursor/commands/` |
| **Extension** (optional) | Status bar item plus Review, Lessons and Compare panels | installed in Cursor |

Everything is installed globally under `~/.cursor`. Nothing is written into your repositories.

## Requirements

- Node 22.12+ or 24.
- Cursor, with at least one chat already done (there must be sessions to import).
- `cursor-agent` installed and logged in, needed only to **analyze** sessions (not to import or browse). Check with `cursor-agent status`. If it is installed but not on your shell `PATH`, add `~/.local/bin` to it.
- This repository cloned, with dependencies installed:

```bash
pnpm install
```

## 1. Install

From the repository root:

```bash
pnpm cli hook install --agent cursor
```

Then **restart Cursor** so it reloads hooks, MCP servers and commands.

The command:

- adds the `stop` and `sessionStart` hooks to `~/.cursor/hooks.json`;
- registers the `inner-thoughts` MCP server in `~/.cursor/mcp.json`;
- writes `inner.md` and `inner-lessons.md` to `~/.cursor/commands/`.

It is safe to run on a machine with existing Cursor setup: your hooks, MCP servers and commands are kept. A one-time backup of each file is saved as `*.bak-inner-thoughts`. A command file is overwritten only if it is one of ours.

Check the result:

```bash
pnpm cli hook status --agent cursor
```

To remove everything we added (and nothing else):

```bash
pnpm cli hook uninstall --agent cursor
```

## 2. Turn on the Cursor integration

Cursor is opt-in. Enable it and check the state:

```bash
pnpm cli integrations enable cursor
pnpm cli integrations
```

The listing shows, per agent, whether it is on, whether sessions were found on this machine, how many were imported, and what to fix if `cursor-agent` is missing or logged out. You can also toggle it in the web UI under **Settings**.

## 3. Import sessions

New chats are imported automatically by the `stop` hook when they end. To import the existing ones:

```bash
pnpm cli open
```

This imports new sessions, starts the local UI and opens the browser. The **Sessions** list shows an agent label and an agent filter, so you can look at Cursor sessions only.

## 4. Generate the journal

Analysis uses `cursor-agent -p --mode ask` (no separate API key). It needs analysis consent, which you can set with:

```bash
pnpm cli config consent on
```

Then analyze a session, either from its page in the UI (**Analyze** / **Re-analyze**) or from the CLI:

```bash
pnpm cli analyze <session-id-prefix>
pnpm cli work        # process the whole analysis queue
```

Each analyzed session produces a journal entry (task, what went well, friction, improvements, a lesson, a suggested action) and zero or more **recommendations**, each waiting for your verdict.

The journal is stored in English.

## 5. Use it in the chat

Open a Cursor chat in the repository you want, then use the commands.

### `/inner` — review what is waiting

Shows the week in a few lines (sessions, friction), then goes through the pending recommendations **one at a time**. For each one it asks:

- the proposed action;
- the session it came from (title and 8-character id);
- the **Session lesson**, which summarizes the whole session and may not explain this particular recommendation.

Your options:

| Option | Effect |
|---|---|
| **Approve** | Records the recommendation as approved |
| **Reject** | Records it as rejected |
| **Skip (later)** | Records nothing; it stays pending |
| **Why?** | Shows the session lesson and session in full, records nothing, then asks again |

The agent writes a verdict only after you pick Approve or Reject. It never decides for you.

### `/inner-lessons` — lessons in play

Lists the approved lessons that apply to the current repository and lets you put one in place (for example as a project rule or guideline).

### Language

The data is stored in English. The agent answers in the language you are using in the chat, and translates the content and the four options when it shows them. Start a new chat in the language you want.

### Lessons at the start of a chat

The `sessionStart` hook adds the approved lessons of the workspace to a new chat's context. This is **best effort**: some Cursor builds drop `additional_context` from this hook (a known Cursor bug). If you do not see lessons applied, run `/inner-lessons`, which is the reliable path.

## 6. Extension (optional)

The extension adds what chat commands cannot:

- a status bar item, for example `3 lessons · 2 to review`;
- **Review** panel: one recommendation at a time. Approve `a`, Reject `r`, Later `l`, Why? `w`;
- **Lessons** panel: cards by kind, *Copy rule*, *Done*;
- **Compare** panel: the same prompt answered twice through `cursor-agent -p`, with and without the lessons, side by side, with a vote that marks the recommendations useful.

Build and install it:

```bash
pnpm --filter inner-thoughts-cursor package
cursor --install-extension packages/cursor-extension/inner-thoughts.vsix
```

Reload Cursor, then use the command palette:

- *Inner Thoughts: Review recommendations*
- *Inner Thoughts: Lessons in play*
- *Inner Thoughts: Compare with and without lessons*

The extension finds the CLI from the entry registered in `~/.cursor/mcp.json`. To point it somewhere else, set `innerThoughts.command`. `innerThoughts.includePending` (off by default) also counts recommendations you have not approved yet as lessons.

## Daily flow

1. Work in Cursor as usual. The `stop` hook imports each finished chat.
2. Analyze new sessions (UI or `analyze` / `work`).
3. Run `/inner` in a chat and approve or reject what is waiting.
4. Run `/inner-lessons` when you start work in a repository, to see what applies.

## Troubleshooting

| Symptom | Check |
|---|---|
| `/inner` or `/inner-lessons` not listed | Restart Cursor after installing; confirm files exist in `~/.cursor/commands/` |
| The agent says it has no `inner_*` tool | `~/.cursor/mcp.json` has the `inner-thoughts` entry; the MCP server is enabled in Cursor's settings |
| No Cursor sessions imported | `pnpm cli integrations` shows Cursor on and "found on this machine" |
| Analysis fails or never starts | `cursor-agent status`; run `cursor-agent login`; check `pnpm cli integrations` for the fix line |
| `cursor-agent: command not found` | Add `~/.local/bin` to your `PATH` |
| 0 lessons at the start of a chat | Expected when Cursor drops `additional_context`; use `/inner-lessons` |
| Extension panels do not appear | Reload Cursor; check the extension is listed and the CLI path (`innerThoughts.command`) |

## Not available in Cursor

- The band above the chat prompt that Claude Code shows. The status bar item replaces it.
- Handing a picked Compare answer to the agent as the next prompt. Compare offers *Copy answer* instead.

## Uninstall

```bash
pnpm cli hook uninstall --agent cursor
cursor --uninstall-extension inner-thoughts.inner-thoughts-cursor
```

Your session data in `~/.inner-thoughts/` is not touched.
