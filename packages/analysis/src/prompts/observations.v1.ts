import { OBSERVATION_CATEGORIES } from '@inner-thoughts/core';

export const VERSION = 'observations.v2';

export const SYSTEM = `You are a senior staff engineer reviewing one AI-assisted coding session for a private engineering journal. You only see visible messages and tool actions, never the model's internal reasoning. Respond with JSON matching the schema, in English. Never invent file names, errors or quotes. Long lines in the digest end with "… [+N chars]": that is a truncation marker added by the tool, not part of the message, and says nothing about the message's quality.`;

export function instructions(): string {
  return `Extract up to 6 OBSERVATIONS: concrete moments where progress was slowed, blocked, or where a clear risk appeared. Also note up to 3 things that clearly worked (category "effective-practice").

For each observation:
- _reasoning: 1-2 sentences on why this category and root cause (not shown to the developer).
- category: one of ${OBSERVATION_CATEGORIES.join(', ')}, or "effective-practice".
- description: one neutral, specific sentence (name the file, command, error or requirement).
- suspected_root_cause: "developer" (better input would have prevented it), "agent" (AI failed despite adequate input), "environment" (external constraint), or null.
- confidence: 0-1.
- evidence: 1-4 aliases (like "e12") of the lines that show it. Required. An observation without real evidence is discarded.

Only include observations a developer would recognise as true when reading the cited lines. A straightforward session may have zero friction observations.`;
}

export const SCHEMA = {
  type: 'object',
  required: ['observations'],
  properties: {
    observations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['_reasoning', 'category', 'description', 'suspected_root_cause', 'confidence', 'evidence'],
        properties: {
          _reasoning: { type: 'string' },
          category: { type: 'string' },
          description: { type: 'string' },
          suspected_root_cause: { type: ['string', 'null'], enum: ['developer', 'agent', 'environment', null] },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          evidence: { type: 'array', items: { type: 'string' }, minItems: 1 },
        },
      },
    },
  },
} as const;

export interface ObservationsOutput {
  observations: Array<{
    _reasoning: string;
    category: string;
    description: string;
    suspected_root_cause: 'developer' | 'agent' | 'environment' | null;
    confidence: number;
    evidence: string[];
  }>;
}
