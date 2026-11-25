# Inner Thoughts for Codex

The Codex integration combines local turn capture and a chat skill. It uses
the documented [notify command](https://learn.chatgpt.com/docs/config-file/config-advanced#notifications)
and [local skills](https://learn.chatgpt.com/docs/build-skills).

Run `inner-thoughts codex-setup` to print a notification configuration and the
bundled skill location. Put the printed `notify` entry at the top level of
`$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), before any tables.
If a notification command already exists, call Inner Thoughts from that
script with the same JSON argument; do not replace your existing notifier.
When developing from source, run setup from the checkout using
`node --import tsx packages/cli/src/index.ts codex-setup`.

Copy or symlink `skills/inner-thoughts` into the target project's
`.agents/skills/inner-thoughts`. Invoke `$inner-thoughts` to load approved
lessons, review the inbox, compare answers, or record feedback. The CLI must
be on PATH, or the skill must be given the source checkout location.

Capture runs after supported completed-turn notifications, respects excluded
repositories and CODEX_HOME, and never enables analysis consent. It imports
the notified thread (or its parent group). It does not run a model after each
turn. Analyze when the work is ready using the UI or `inner-thoughts analyze
<id>`. To refresh an existing journal, use `--force`; this regenerates its
recommendations, so review existing approvals before doing so.

`inner-thoughts compare "your question" --agent codex --repo /project --json`
returns two drafts and the lesson IDs. It requires analysis consent, uses the
configured Codex model, and does not record a vote automatically. It reuses
the shared `compare-vote`, `review`, `asset`, and `feedback` commands.

This skill loads lessons when used. Claude's every-request system-prompt
injection, custom status band, and custom panes are not implemented in Codex.
Review and comparison happen in the conversation instead.

## Import behavior

- Child threads with a known parent are grouped into that parent's import;
  orphaned children remain readable standalone sessions.
- Rollout events retain detailed token usage. SQLite supplies catalog titles
  and events after the last rollout event; overlapping history is not copied.
  This does not reconstruct holes inside an overlapping rollout.
- Unsupported SQLite schemas produce a diagnostic while JSONL import
  continues. Unknown history item types are reported without dumping content.
- Database-only usage is shown as unknown, and mixed-source totals are labeled
  as reported usage rather than a complete account total.
- Metrics recognize explicit shell and patch events. Commands or edits hidden
  inside an opaque orchestration script are not reconstructed from JavaScript.
- Reimporting after this upgrade refreshes Codex checkpoints. Previously
  imported standalone child sessions are retained to preserve old journals;
  they can coexist with the newly grouped parent until removed in the UI.

Setup only prints instructions. It does not edit the user's Codex config,
install a skill globally, enable consent, or start a background service.
