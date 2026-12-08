# Inner Thoughts for Codex

The Codex integration uses [lifecycle hooks](https://learn.chatgpt.com/docs/hooks)
for automatic capture, analysis, and lesson loading, plus a
[local skill](https://learn.chatgpt.com/docs/build-skills) for review and comparison.

Run `inner-thoughts init --agent codex` to install hooks and set up consent.
Use `--agent all` (the default) to set up both providers. Existing hooks are
preserved and a backup is kept. Manage hooks independently with:

```sh
inner-thoughts hook status --agent codex
inner-thoughts hook install --agent codex
inner-thoughts hook uninstall --agent codex
```

Hooks are installed in `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`).
Open `/hooks` in Codex to review and trust them. New or changed hooks need
Codex's trust review; the installer never bypasses it. Hooks must be enabled
in your Codex configuration. Use a Codex version supporting these lifecycle
events. `inner-thoughts codex-setup` previews the entries and skill location
without changing files. From source, prepend
`node --import tsx packages/cli/src/index.ts` instead of `inner-thoughts`.

Install the bundled skill with `inner-thoughts codex-setup --install-skill --repo /project`.
This creates `.agents/skills/inner-thoughts/SKILL.md` and preserves an existing
customized skill. Repeating it with identical contents is safe. Without
`--install-skill`, `codex-setup` remains a read-only preview. You can also copy
or symlink `skills/inner-thoughts` manually. Invoke `$inner-thoughts` to load approved
lessons, review the inbox, compare answers, or record feedback. The CLI must
be on PATH, or the skill must be given the source checkout location.

`Stop` captures each completed turn locally. `SessionEnd` captures again and
queues analysis in the background if consent is enabled, matching Claude's
session-end workflow. In Codex, ending a session means closing normally,
archiving/deleting an open conversation, or an idle session ending; simply
switching tabs does not necessarily end it. Capture and analysis respect
excluded repositories, CODEX_HOME, and the analysis recursion guard.

Repeated hook delivery is idempotent, and background/web workers cannot claim
the same job concurrently. Session-end capture follows the shared analysis cutoff and settlement rules.
New sessions are analyzed with consent; changed sessions can be reanalyzed at
session end, preserving user edits and matching recommendation approvals.
Use `init --agent codex --backfill 0` for real-time-only setup, or choose a
backfill window. Codex usage costs remain unreported rather than estimated
from Claude pricing.

`SessionStart` and `UserPromptSubmit` reload approved repository lessons and
personal guidelines as additional developer context, with source session IDs.
Approval or rejection is reflected on the next turn. Codex displays a hook
status message with lesson count, source-session count, and pending-review count.
Only approved lessons are injected by default. To include clearly labeled
unreviewed suggestions, use `inner-thoughts config codex-include-pending on`;
use `off` to restore approved-only injection. These local lookups do not call a model;
the added context does contribute to the session's normal token usage.

`inner-thoughts compare "your question" --agent codex --repo /project --json`
returns two drafts and the lesson IDs. It requires analysis consent, uses the
configured Codex model, and does not record a vote automatically. It reuses
the shared `compare-vote`, `review`, `asset`, and `feedback` commands.

Review, comparisons, voting, rule snippets, and adoption feedback happen in
the conversation through the skill. The inbox starts with three recommendations,
supports expand/show-all/repository scope, and moves skipped items to the back
of a conversation-local queue. Lessons are grouped by kind with copyable rules
and Done feedback. After a comparison vote, Run this plan and Edit this plan
provide conversational handoffs; execution requires the user's instruction. Claude's custom panes and persistent
status band are not reproduced; Codex uses its native hook status messages.
Hook context is refreshed per user turn and on session start/compaction,
rather than on every model request inside a turn.

### Older Codex versions

`codex-setup` also prints the legacy `notify` entry. Configure it at the top
level of `config.toml` if lifecycle hooks are unavailable. It captures and
queues analysis after a completed turn with consent enabled, then starts the
background worker. Unlike native session-end hooks, it can analyze before the
whole session is finished. Preserve an existing notifier by chaining commands
in its script, and do not enable both capture mechanisms. Legacy notify cannot
inject lessons; use the skill to load them manually.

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

`codex-setup` previews instructions unless `--install-skill` is supplied. `init`
and `hook install` write hook configuration for the selected agent.
`hook status --agent codex` also reports missing CLI targets. They do not install the skill globally
or bypass Codex hook trust. Analysis uses the existing CLI account and consent.
