# Pilot baseline — 13 broker sessions (2026-11-04)

Run with `inner-thoughts analyze <id>` on the real store (`~/.inner-thoughts`),
runner `claude-cli`, small model haiku 4.5, strong model sonnet 5, prompts
`observations.v1` + `journal.v1`.

## Capture

| metric | value |
|---|---|
| Claude Code sessions found on disk | 225 (all imported, 1 516 redaction hits) |
| broker sessions | 13 / 13 captured and analyzed |
| parse failures | 0 |

## Cost and latency

| session | events | complicated | journal model | cost (US$) |
|---|---|---|---|---|
| 1b4ebdf5 SQLAlchemy session parameter convention | 406 | yes | sonnet | 0.69 |
| d8613868 Staging data migration PII | 513 | yes | sonnet | 0.62 |
| 572b4d72 Staging data migration PII | 590 | yes | sonnet | 0.51 |
| ab7a6ae5 Staging data migration PII | 494 | yes | sonnet | 0.51 |
| 435a9796 Staging data migration PII | 571 | yes | sonnet | 0.43 |
| 288571f5 SQLAlchemy session parameter convention | 37 | yes | sonnet | 0.23 |
| 4a4154f4 Verificação de staging | 43 | yes | sonnet | 0.16 |
| 318aeaab Savings Score 2.0 PRD | 41 | no | haiku | 0.09 |
| d4c89e9c Verificação de staging | 6 | no | haiku | 0.07 |
| 079c62c6 SQLAlchemy sessions em um processo | 5 | no | haiku | 0.07 |
| 0b4408a3 Crédito para Fable | 0 | no | haiku | 0.04 |
| bdf06d78 Regras de workflow local | 3 | no | haiku | 0.04 |
| 0e6e32b1 Mensagem de despedida | 0 | no | haiku | 0.02 |

Total US$ 3.46 for 13 sessions (72 observations, 31 recommendations); ~21 min wall clock (sequential, ~1.5 min per
session on average, up to 3 min for the 500-event ones). The sonnet journal
call dominates: 200–290k input tokens on the big sessions, because the digest
budget (110k chars) plus the observations are sent in full.

## Quality — Claude's review (2026-11-04; Leandro to confirm)

Method: read all 13 entries, spot-checked the strongest claims against the
stored events, and re-validated every evidence id (321 references, 0 invalid).

| session | verdict | notes |
|---|---|---|
| 1b4ebdf5 SQLAlchemy (406 ev) | **useful** | Friction/learning match the transcript (579 failed + 1377 errors, DBOS `launch()`, untracked test file). Checklist rec is actionable. One rec ("ask how different from Devin's PR") is minor. |
| 288571f5 SQLAlchemy (37 ev) | **useful** | Correctly identifies the permission-prompt blow-up and the user's strong complaint; evidence points at the exact messages. Rec "avoid cd && / loops / pipes" is concrete. Rec to auto-run `fewer-permission-prompts` is nice-to-have. |
| 4a4154f4 Staging keys (43 ev) | **useful** | 77-min duration confirmed; read-only posture and the wrong "dev has newer keys" hypothesis are both real. `docs/secrets-sync.md` + `check_keys.py` recs are genuinely reusable. |
| d8613868 Staging PII (513 ev) | **useful** | Docker `-v`, RLS/supabase_vault, `$COMMON` under zsh: all real and specific. Best of the four duplicates. |
| 572b4d72 Staging PII (590 ev) | **partial** | Correct, but ~70% overlaps d8613868/ab7a6ae5/435a9796 (same work resumed). Unique bit: "re-check Clerk/Infisical state read-only at task start" and the broker-staging Infisical mistake. |
| ab7a6ae5 Staging PII (494 ev) | **partial** | Same overlap. Pre-flight checklist rec is the most actionable of the set. |
| 435a9796 Staging PII (571 ev) | **partial** | Same overlap. Rec "`--disable-row-security` by default" is the single most concrete project rule in the pilot. |
| 318aeaab Savings Score PRD (41 ev) | **partial** | Friction about vague file path is real but trivial; "ask requirements before exploring" is generic advice, and arguably wrong for a plan request (exploring first was fine). |
| d4c89e9c Staging keys (6 ev) | **partial** | The rejected tool call is real. "Memory file 7 days old is stale" is speculative; three recs for a 6-event session is too many. |
| 079c62c6 SQLAlchemy / Linear (5 ev) | **partial** | Linear auth friction is real; "attempted bash without approval" overstates one rejected call. Low value session. |
| bdf06d78 CLAUDE.local.md (3 ev) | **incorrect-ish** | Nothing went wrong; the entry praises the agent and invents recs ("document in README", "replicate in other projects") with no friction behind them. Should have been skipped. |
| 0e6e32b1 Farewell message (0 tools) | **incorrect-ish** | Not an engineering session. The one finding (stated the obvious) is true but produces a useless personal guideline. Should have been skipped. |
| 0b4408a3 Fable credit (0 tools) | **incorrect** | Single Q&A turn; the "improvement" is based on a digest truncation marker (`[+199 chars]`), i.e. the model misread the digest format as evidence of verbosity. Should have been skipped. |

Tally: 4 useful, 6 partial, 3 incorrect/no-value → 10/13 (77%) with at least
some value; 4/13 (31%) I would act on without editing.

What the review suggests changing before the next run:

1. **Skip gate**: sessions with 0 tool calls, or < 3 tool calls and 0
   errors/corrections, should get no journal (or a one-line "nothing to learn").
   Would have removed the 3 incorrect entries and saved US$0.10 + noise.
2. **Resumed-session dedup**: group sessions sharing a title and overlapping
   time window; analyze once, or pass the previous entry as context and ask
   only for what is new. Would collapse 4 entries into 1 and save ≈US$1.4.
3. **Digest format leak**: tell the model that `[+N chars]` is a truncation
   marker, not content.
4. **Cap recommendations** at 1–2 for sessions with < 20 events; today every
   session yields ≥1 rec, which trains the user to ignore them.
5. Root cause is skewed to `environment`/`agent`; the "developer" side (the
   actual coaching target) appears mostly in the SQLAlchemy and keys sessions.
   Worth a prompt nudge: "what could the developer have said or checked earlier?"

## Open questions for the pilot

1. Keep sonnet for complicated sessions (≈US$0.5 each) or test haiku-only?
2. Lower `autoAnalyzeDays` (7 → 1) or analyze only on demand from the UI?
3. Add a cheap "is there anything to learn here?" gate before the journal call.

## Changes applied after the review (2026-11-04, prompts v2)

1. **Trivial gate** (`signals.trivial`): no tool calls, or < 3 calls with no
   error, rejection, correction or edit → session marked analyzed, no LLM call.
   Re-running `0b4408a3` and `0e6e32b1` with `--force` now writes no entry
   (US$0). `bdf06d78` still gets one (it wrote a file) but with 0 recs.
2. **Resumed-session context** (`store.relatedJournals`): entries of sessions
   with the same repository + title, ended earlier, within 14 days, are passed
   to the journal prompt with "report only what is new". Re-running `572b4d72`
   produced an entry about the Infisical project mix-up, Clerk verification
   drift and the `multi_business` flag — none of the RLS / `docker rm -v` /
   `pg_dump -t` findings already covered by the earlier three. Cost US$0.74
   (the digest is still sent in full; the saving is in noise, not tokens).
3. **Truncation marker** explained in both system prompts.
4. **Recommendation cap**: 1 for sessions under 20 events, 2 normal, 3 complicated;
   "zero is a valid answer" added to the prompt.
5. Improvements now ask for what the developer could have said or checked
   earlier (coaching angle).

Observations (small model) are still per-session and still repeat across
resumed sessions; dedup there is a follow-up.
