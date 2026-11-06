// Fixed observation categories. Cross-session pattern counts only work when
// categories are stable, so free text is not allowed here.
export const OBSERVATION_CATEGORIES = [
  'wrong-approach',
  'knowledge-gap',
  'stale-assumptions',
  'incomplete-requirements',
  'late-requirement',
  'scope-leak',
  'context-loss',
  'repeated-error',
  'debug-loop',
  'missing-verification',
  'documentation-gap',
  'tooling-limitation',
] as const;

export type ObservationCategory = (typeof OBSERVATION_CATEGORIES)[number];
