// The text lessons turn into when handed to an agent. Shared by every
// integration that injects them (Claude Code mod, Cursor hook, comparisons).
export interface LessonLike {
  assetType: string;
  proposedAction: string;
  learning: string;
  sessionId: string;
  title: string | null;
  startedAt: string;
}

export function lessonsText(items: LessonLike[]): string {
  const lines = items.map((l) => {
    const from = `session ${l.sessionId.slice(0, 8)}${l.title ? ` "${l.title}"` : ''}, ${l.startedAt.slice(0, 10)}`;
    return `- [${l.assetType}] ${l.proposedAction}\n  Why: ${l.learning}\n  (Inner Thoughts, ${from})`;
  });
  return [
    "# Lessons from this developer's past sessions (Inner Thoughts)",
    '',
    "Inner Thoughts analyzed this developer's earlier agent sessions in this repository and extracted the lessons below. " +
      'Apply them whenever they are relevant to the task. When one changes what you do or recommend, say so in one short line, ' +
      'for example "Applying an Inner Thoughts lesson from session 1b4ebdf5: ...". Do not list them when none applies.',
    '',
    ...lines,
  ].join('\n');
}
