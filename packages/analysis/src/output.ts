// Checks what the model returned before any of it reaches the store.
// `--json-schema` makes a mismatch rare, not impossible (another provider, an
// older CLI, `"default"` models). A missing required field stops the analysis
// with a clear error, so the job fails and is retried instead of writing NULLs.
// A malformed item inside a list is dropped and counted.
import type * as journalPrompt from './prompts/journal.v1.js';
import type * as obsPrompt from './prompts/observations.v1.js';

export class OutputError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const ROOT_CAUSES = new Set(['developer', 'agent', 'environment']);

export function readObservations(json: unknown): { output: obsPrompt.ObservationsOutput; dropped: number } {
  if (!isObj(json) || !Array.isArray(json.observations)) {
    throw new OutputError('the model output does not match the observations schema: "observations" must be a list');
  }
  let dropped = 0;
  const observations: obsPrompt.ObservationsOutput['observations'] = [];
  for (const o of json.observations) {
    if (!isObj(o) || !isText(o.category) || !isText(o.description)) {
      dropped++;
      continue;
    }
    observations.push({
      _reasoning: typeof o._reasoning === 'string' ? o._reasoning : '',
      category: o.category,
      description: o.description,
      suspected_root_cause: typeof o.suspected_root_cause === 'string' && ROOT_CAUSES.has(o.suspected_root_cause)
        ? (o.suspected_root_cause as 'developer' | 'agent' | 'environment')
        : null,
      confidence: typeof o.confidence === 'number' && Number.isFinite(o.confidence) ? o.confidence : 0.5,
      evidence: strings(o.evidence),
    });
  }
  return { output: { observations }, dropped };
}

export function readJournal(json: unknown): journalPrompt.JournalOutput {
  if (!isObj(json)) throw new OutputError('the model output does not match the journal schema: expected a JSON object');
  const missing = (['task', 'learning'] as const).filter((k) => !isText(json[k]));
  if (missing.length) throw new OutputError(`the model output does not match the journal schema: ${missing.map((k) => `"${k}"`).join(' and ')} must be text`);
  const findings = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter((f): f is Obj => isObj(f) && isText(f.text)).map((f) => ({ text: f.text as string, evidence: strings(f.evidence) }));
  return {
    task: json.task as string,
    successes: findings(json.successes),
    friction: findings(json.friction),
    improvements: findings(json.improvements),
    learning: json.learning as string,
    suggested_action: isText(json.suggested_action) ? json.suggested_action : null,
    recommendations: (Array.isArray(json.recommendations) ? json.recommendations : [])
      .filter((r): r is Obj => isObj(r) && isText(r.proposed_action))
      .map((r) => ({ proposed_action: r.proposed_action as string, asset_type: typeof r.asset_type === 'string' ? r.asset_type : '' })),
  };
}
