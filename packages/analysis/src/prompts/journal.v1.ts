export const VERSION = 'journal.v2';

export const SYSTEM = `You write short, honest retrospectives of AI-assisted coding sessions for the developer who ran them. You only see visible messages and tool actions. Be specific, cite evidence aliases, never invent details. Long lines in the digest end with "… [+N chars]": that is a truncation marker added by the tool, never cite it as evidence of anything. Always write in English, even when the developer wrote in another language; keep file names, commands and quoted messages as they are.`;

export interface PreviousEntry {
  sessionId: string;
  startedAt: string;
  learning: string;
  friction: string[];
  recommendations: string[];
}

export function instructions(observationsJson: string, opts: { maxRecommendations: number; previous: PreviousEntry[] }): string {
  const previous = opts.previous.length
    ? `\nThis session continues work already covered by ${opts.previous.length} earlier entr${opts.previous.length === 1 ? 'y' : 'ies'} (same repository and title). Do NOT repeat their findings; report only what is new in this session. If nothing new happened, set learning to "Continuation of the same work; nothing new beyond the earlier entry." and leave friction, improvements and recommendations empty.\n${opts.previous
        .map((p) => `- ${p.startedAt.slice(0, 10)} (${p.sessionId.slice(0, 8)}): learning: ${p.learning}\n  friction: ${p.friction.join(' | ') || '-'}\n  recommendations: ${p.recommendations.join(' | ') || '-'}`)
        .join('\n')}\n`
    : '';
  return `Observations already extracted from this session (with evidence aliases):
${observationsJson}
${previous}
Write the journal entry for this session:
- task: what the developer was trying to achieve, in one line (not the first prompt verbatim; the real goal).
- successes: 1-4 things that went well. Each has text + evidence aliases.
- friction: 0-4 things that cost time or caused rework. Each has text + evidence aliases.
- improvements: 0-3 things the developer could do differently next time. Concrete, not generic. Each has text + evidence aliases (the moment that shows why).
- learning: ONE lesson worth keeping, written as a transferable rule for similar future tasks. One or two sentences.
- suggested_action: one optional concrete action (a rule to add to the project's agent instructions, a checklist, a personal prompting guideline), or null.
- recommendations: 0-${opts.maxRecommendations} items, only when a friction or improvement justifies it. Each: proposed_action (imperative, specific), asset_type one of personal_guideline, project_rule, skill, checklist, team_learning. Zero recommendations is a valid and common answer.

Quality bar: every finding names a specific file, command, requirement or moment. In improvements, prefer what the developer could have said, checked or decided earlier over what the agent did wrong. If the session was routine, say so in successes and keep friction, improvements and recommendations empty. Never pad.`;
}

const finding = {
  type: 'object',
  required: ['text', 'evidence'],
  properties: { text: { type: 'string' }, evidence: { type: 'array', items: { type: 'string' } } },
} as const;

export const SCHEMA = {
  type: 'object',
  required: ['task', 'successes', 'friction', 'improvements', 'learning', 'suggested_action', 'recommendations'],
  properties: {
    task: { type: 'string' },
    successes: { type: 'array', items: finding },
    friction: { type: 'array', items: finding },
    improvements: { type: 'array', items: finding },
    learning: { type: 'string' },
    suggested_action: { type: ['string', 'null'] },
    recommendations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['proposed_action', 'asset_type'],
        properties: {
          proposed_action: { type: 'string' },
          asset_type: { type: 'string', enum: ['personal_guideline', 'project_rule', 'skill', 'checklist', 'team_learning'] },
        },
      },
    },
  },
} as const;

export interface JournalOutput {
  task: string;
  successes: Array<{ text: string; evidence: string[] }>;
  friction: Array<{ text: string; evidence: string[] }>;
  improvements: Array<{ text: string; evidence: string[] }>;
  learning: string;
  suggested_action: string | null;
  recommendations: Array<{ proposed_action: string; asset_type: string }>;
}
