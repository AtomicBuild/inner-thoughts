// Turns an approved recommendation into a reusable asset as text. Nothing is
// written to any repository: the developer copies it where they want it.
import type { JournalEntry, Recommendation, Session } from '@inner-thoughts/core';

export function renderAsset(rec: Recommendation, journal: JournalEntry, session: Session): { filename: string; text: string } {
  const date = session.startedAt.slice(0, 10);
  const provenance = `<!-- source: Inner Thoughts · session ${session.id.slice(0, 8)} (${date})${session.title ? ` · ${session.title}` : ''} -->`;
  const repo = session.repository?.split('/').pop() ?? 'project';
  switch (rec.assetType) {
    case 'project_rule':
      return {
        filename: 'CLAUDE.md (or AGENTS.md) snippet',
        text: `${provenance}\n## Rule\n\n${rec.proposedAction}\n\nWhy: ${journal.learning}\n`,
      };
    case 'checklist':
      return {
        filename: `checklist-${repo}.md`,
        text: `${provenance}\n# Checklist\n\n${rec.proposedAction}\n\nContext: ${journal.task}\n\n- [ ] …\n`,
      };
    case 'skill':
      return {
        filename: 'SKILL.md',
        text: `---\nname: ${rec.proposedAction.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '')}\ndescription: ${rec.proposedAction}\n---\n${provenance}\n\n# Steps\n\n1. …\n\n# Lesson behind this skill\n\n${journal.learning}\n`,
      };
    case 'team_learning':
      return {
        filename: 'team-learning.md',
        text: `${provenance}\n**Practice:** ${rec.proposedAction}\n\n**What we saw:** ${journal.friction.map((f) => f.text).join(' ') || journal.task}\n\n**Lesson:** ${journal.learning}\n`,
      };
    case 'personal_guideline':
    default:
      return {
        filename: 'my-prompting-guidelines.md',
        text: `${provenance}\n- ${rec.proposedAction}\n  - Lesson: ${journal.learning}\n`,
      };
  }
}
