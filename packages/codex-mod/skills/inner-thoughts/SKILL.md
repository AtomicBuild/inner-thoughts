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

Run `inner-thoughts overview --repo <project> --json`. Present the pending
recommendations with their IDs, actions, and reasons. Record the user's
verdict with `inner-thoughts review <id> approve|reject --json`; do not infer
approval from silence or from a request to show recommendations. Skip means
leave the recommendation unchanged. Reload lessons after approval.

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
the vote log unless requested. A vote for B records useful feedback. A vote
alone does not authorize executing the proposed plan; follow the user's
instruction to execute or revise it.

Use structured arguments or proper shell quoting for paths, prompts, and IDs;
never interpolate lesson text as shell code.
