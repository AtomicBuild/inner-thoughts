// Terminal rendering of a journal entry in the PRD format.
import type { Event } from '@inner-thoughts/core';
import type { AnalysisResult } from './pipeline.js';

export function renderJournal(r: AnalysisResult, events: Event[]): string {
  const byId = new Map(events.map((e) => [e.id, e]));
  const cite = (ids: string[]) =>
    ids
      .map((id) => {
        const e = byId.get(id);
        if (!e) return id;
        const who = e.type === 'user_message' ? 'you' : e.type === 'assistant_message' ? 'agent' : e.toolName ?? e.type;
        const text = e.type === 'tool_call' ? (e.toolInput ?? '') : e.content;
        return `${who}@${e.timestamp.slice(11, 16)} "${text.replace(/\s+/g, ' ').slice(0, 70)}"`;
      })
      .join('; ');
  const list = (items: Array<{ text: string; evidence: string[] }>) =>
    items.length ? items.map((i) => `  - ${i.text}\n      ↳ ${cite(i.evidence)}`).join('\n') : '  (none)';
  const s = r.signals;
  const lines = [
    `# ${r.session.title ?? r.session.id}`,
    `${r.session.startedAt.slice(0, 16).replace('T', ' ')} · ${s.durationMinutes} min · ${s.userTurns} turns · ${s.toolCalls} tool calls (${s.toolErrors} errors) · ${s.filesChanged.length} files · tests ${s.testsRun}/${s.testsFailed} failed`,
    '',
  ];
  if (!r.journal) {
    lines.push(r.skipped ? `No journal: ${r.skipped}.` : 'No journal: external analysis is not enabled (signals only).');
    return lines.join('\n');
  }
  lines.push(
    `Task: ${r.journal.task}`,
    '',
    'What went well',
    list(r.journal.successes),
    '',
    'What caused friction',
    list(r.journal.friction),
    '',
    'What could improve',
    list(r.journal.improvements),
    '',
    `Lesson worth keeping\n  ${r.journal.learning}`,
    '',
    `Suggested action\n  ${r.journal.suggestedAction ?? '(none)'}`,
  );
  if (r.recommendations.length) {
    lines.push('', 'Recommendations (pending your approval)');
    for (const rec of r.recommendations) lines.push(`  - [${rec.assetType}] ${rec.proposedAction}`);
  }
  if (r.observations.length) {
    lines.push('', `Observations (${r.observations.length})`);
    for (const o of r.observations) lines.push(`  - ${o.category} (${o.suspectedRootCause ?? '?'}, ${Math.round(o.confidence * 100)}%): ${o.description}`);
  }
  lines.push('', r.costUsd === null ? 'cost not reported by provider (token usage recorded)' : `cost $${r.costUsd.toFixed(4)}`);
  return lines.join('\n');
}
