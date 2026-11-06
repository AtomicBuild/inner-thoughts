// Session analysis (PRD 5C): signals (code) → observations (small model) →
// journal + recommendations (strong model only when the session is complicated).
// Runs after the session ended; nothing here is on the developer's critical path.
import { randomUUID } from 'node:crypto';
import type { Event, JournalEntry, Observation, Recommendation, Session } from '@inner-thoughts/core';
import { OBSERVATION_CATEGORIES } from '@inner-thoughts/core';
import type { Store } from '@inner-thoughts/store';
import { buildDigest } from './digest.js';
import { computeSignals, type Signals } from './signals.js';
import * as obsPrompt from './prompts/observations.v1.js';
import * as journalPrompt from './prompts/journal.v1.js';
import type { LlmRunner } from './runner.js';

export interface AnalysisOptions {
  runner: LlmRunner | null; // null = no consent for external analysis: signals only
  models: { small: string; strong: string };
  log?: (msg: string) => void;
}

export interface AnalysisResult {
  session: Session;
  signals: Signals;
  observations: Observation[];
  journal: JournalEntry | null;
  recommendations: Recommendation[];
  dropped: number; // observations discarded for citing evidence that does not exist
  costUsd: number;
  skipped: string | null; // why no journal was written (trivial session), or null
  continues: string[]; // earlier sessions of the same work whose entries were passed as context
}

const VALID_CATEGORIES = new Set<string>([...OBSERVATION_CATEGORIES, 'effective-practice']);

function resolveEvidence(aliases: Map<string, string>, refs: string[]): string[] {
  const ids: string[] = [];
  for (const r of refs) {
    const id = aliases.get(r.replace(/^\[|\]$/g, '').trim());
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export async function analyzeSession(store: Store, sessionId: string, opts: AnalysisOptions): Promise<AnalysisResult> {
  const log = opts.log ?? (() => {});
  const session = store.getSession(sessionId);
  if (!session) throw new Error(`session ${sessionId} not found`);
  const events: Event[] = store.getEvents(sessionId);
  const signals = computeSignals(events);
  log(`signals: ${signals.userTurns} turns, ${signals.toolCalls} tools, ${signals.toolErrors} errors, ${signals.userCorrections} corrections, complicated=${signals.complicated}`);

  const result: AnalysisResult = { session, signals, observations: [], journal: null, recommendations: [], dropped: 0, costUsd: 0, skipped: null, continues: [] };
  if (signals.trivial) {
    result.skipped = `trivial session (${signals.toolCalls} tool calls, no errors, corrections or edits): nothing to learn`;
    log(result.skipped);
    store.saveAnalysis(sessionId, { observations: [], journal: null, recommendations: [], runs: [] });
    return result;
  }
  if (!opts.runner) {
    log('no consent for external analysis: stored signals only');
    store.saveAnalysis(sessionId, { observations: [], journal: null, recommendations: [], runs: [] });
    return result;
  }

  const digest = buildDigest(session, events, signals);
  if (digest.truncated) log('digest truncated to fit the budget');
  const runs: Parameters<Store['saveAnalysis']>[1]['runs'] = [];

  // 1. Observations (small model)
  const obsRes = await opts.runner.complete({
    system: obsPrompt.SYSTEM,
    user: `${digest.text}\n\n${obsPrompt.instructions()}`,
    schema: obsPrompt.SCHEMA,
    model: opts.models.small,
  });
  runs.push({ stage: 'observations', promptVersion: obsPrompt.VERSION, model: obsRes.model, tokensIn: obsRes.tokensIn, tokensOut: obsRes.tokensOut, costUsd: obsRes.costUsd });
  result.costUsd += obsRes.costUsd ?? 0;
  const obsOut = obsRes.json as obsPrompt.ObservationsOutput;
  for (const o of obsOut.observations ?? []) {
    const evidence = resolveEvidence(digest.aliases, o.evidence ?? []);
    if (evidence.length === 0 || !VALID_CATEGORIES.has(o.category)) {
      result.dropped++;
      continue;
    }
    result.observations.push({
      id: randomUUID(),
      sessionId,
      category: o.category,
      description: o.description,
      evidence,
      suspectedRootCause: o.suspected_root_cause ?? null,
      confidence: Math.max(0, Math.min(1, o.confidence ?? 0.5)),
    });
  }
  log(`observations: ${result.observations.length} kept, ${result.dropped} dropped`);

  // 2. Journal + recommendations (strong model only when it is worth it)
  const idToAlias = new Map([...digest.aliases].map(([a, id]) => [id, a]));
  const obsForPrompt = result.observations.map((o) => ({
    category: o.category,
    description: o.description,
    root_cause: o.suspectedRootCause,
    evidence: o.evidence.map((id) => idToAlias.get(id)),
  }));
  const model = signals.complicated ? opts.models.strong : opts.models.small;
  // Resumed sessions share the first message's timestamp, so order by when they ended.
  const related = store.relatedJournals(sessionId).filter((r) => r.endedAt < session.endedAt);
  result.continues = related.map((r) => r.sessionId);
  if (related.length) log(`continues ${related.map((r) => r.sessionId.slice(0, 8)).join(', ')}: earlier entries passed as context`);
  const previous: journalPrompt.PreviousEntry[] = related.map((r) => ({
    sessionId: r.sessionId,
    startedAt: r.startedAt,
    learning: r.entry.learning,
    friction: r.entry.friction.map((f) => f.text),
    recommendations: r.recommendations.map((x) => x.proposedAction),
  }));
  const maxRecommendations = events.length < 20 ? 1 : signals.complicated ? 3 : 2;
  const jRes = await opts.runner.complete({
    system: journalPrompt.SYSTEM,
    user: `${digest.text}\n\n${journalPrompt.instructions(JSON.stringify(obsForPrompt, null, 1), { maxRecommendations, previous })}`,
    schema: journalPrompt.SCHEMA,
    model,
  });
  runs.push({ stage: 'journal', promptVersion: journalPrompt.VERSION, model: jRes.model, tokensIn: jRes.tokensIn, tokensOut: jRes.tokensOut, costUsd: jRes.costUsd });
  result.costUsd += jRes.costUsd ?? 0;
  const j = jRes.json as journalPrompt.JournalOutput;
  const finding = (f: { text: string; evidence: string[] }) => ({ text: f.text, evidence: resolveEvidence(digest.aliases, f.evidence ?? []) });
  const journalId = randomUUID();
  result.journal = {
    id: journalId,
    sessionId,
    task: j.task,
    successes: (j.successes ?? []).map(finding),
    friction: (j.friction ?? []).map(finding),
    improvements: (j.improvements ?? []).map(finding),
    learning: j.learning,
    suggestedAction: j.suggested_action ?? null,
    editedByUser: false,
  };
  result.recommendations = (j.recommendations ?? []).slice(0, maxRecommendations).map((r) => ({
    id: randomUUID(),
    journalEntryId: journalId,
    proposedAction: r.proposed_action,
    assetType: (['personal_guideline', 'project_rule', 'skill', 'checklist', 'team_learning'].includes(r.asset_type) ? r.asset_type : 'personal_guideline') as Recommendation['assetType'],
    approval: 'pending',
    adoption: null,
    subsequentResult: null,
    feedback: null,
  }));
  log(`journal written with ${model} (${result.recommendations.length} recommendations, $${result.costUsd.toFixed(4)})`);

  store.saveAnalysis(sessionId, { observations: result.observations, journal: result.journal, recommendations: result.recommendations, runs });
  return result;
}
