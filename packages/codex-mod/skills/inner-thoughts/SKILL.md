---
name: inner-thoughts
description: Load and apply approved Inner Thoughts lessons, review the learning inbox, compare answers with and without lessons, or record feedback on coding-session recommendations.
---

# Inner Thoughts

Use the installed `inner-thoughts` CLI. In its source checkout, use
`node --import tsx packages/cli/src/index.ts` from the checkout root instead.
Pass the user's actual project directory as `--repo`; do not confuse it with
the Inner Thoughts checkout. If the CLI is unavailable, explain the setup
requirement without installing or changing configuration implicitly.

## Apply lessons

Run `inner-thoughts lessons --repo <project> --json` and read the approved
lessons. Apply relevant lessons to the current task, respecting the user's
current instructions. Say briefly which lessons influenced the work, with
their source session IDs. Reload after approvals, when changing repositories,
or when the user asks to refresh. If Inner Thoughts lifecycle hooks are installed
and trusted, Codex also reloads approved lessons before each user turn and at
session start or compaction. This skill works manually without those hooks;
it does not install or trust them implicitly.

## Review the learning inbox

Run `inner-thoughts overview --repo <project> --json`. Start with three pending
recommendations, with their IDs, proposed actions, types, and source sessions.
Show the active lesson count, pending count, and `week.text` as a short status.
Offer Approve, Reject, Skip, Expand lesson, Show all, and repository/all scope.
Use `inner-thoughts overview --repo <project> --scope all --json` for all repositories; default
to repository scope. Expand shows the recommendation's `learning` explanation.
Keep an ordered queue of IDs in this conversation: Skip moves the selected ID
to the back and brings the next hidden recommendation into the three-card view.
Show all displays the queue; Show fewer restores three. On refresh, remove IDs
no longer pending and append newly discovered IDs. Reset the queue on scope change.
If conversational state is lost, reload the overview instead of guessing IDs.

Record the user's
verdict with `inner-thoughts review <id> approve|reject --json`; do not infer
approval from silence or from a request to show recommendations. Skipping changes only the conversational queue, not approval
in the store. Reload lessons after approval.

For a lesson browser, run `inner-thoughts lessons --repo <project> --json`, group lessons by
asset type, and show their source and adoption feedback. Offer Show rule and Done.
Show rule displays a copyable snippet; prefer AGENTS.md for Codex project rules.
Use `inner-thoughts asset <id> --json` to show a reusable rule or skill snippet.
Only write it into the user's repository if requested. Record adoption with
`inner-thoughts feedback <id> completed --json` after the user confirms it was
adopted, or after you complete an authorized adoption. Use `useful` or
`incorrect` only for feedback the user actually supplies.

## Compare answers

For a requested comparison, run `inner-thoughts compare <prompt> --agent codex
--repo <project> --json`. This uses two model calls and requires existing
analysis consent; do not enable consent yourself. Present A (baseline) and B
(with lessons) as drafts that have not inspected the project. Preserve the
returned lesson IDs and model names. Both calls inherit CLI configuration;
if the reported models differ, disclose that the comparison is not controlled
for model choice.

Ask which answer the user prefers. Only after an explicit vote, pass JSON on
stdin to `inner-thoughts compare-vote` with `winner` (`baseline`, `lessons`, or
`same`), `lessonIds`, `repository`, and `model`. Do not include the prompt in
the vote log unless requested. A vote for B records useful feedback.

After recording the vote, offer Run this plan or Edit this plan. For "same",
use B as the handoff draft. Include the original question, selected draft, and
its lack of repository inspection in the handoff. If execution is authorized,
inspect the repository and validate the draft before implementing it. If the
user wants to edit, provide a copyable prompt; do not claim to populate a native
prompt box. A vote alone does not authorize executing the proposed plan.

Use structured arguments or proper shell quoting for paths, prompts, and IDs;
never interpolate lesson text as shell code.
