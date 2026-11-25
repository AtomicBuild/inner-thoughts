import type { Lesson } from '@inner-thoughts/store';
import type { LlmRunner } from './runner.js';

export async function compareLessons(runner: LlmRunner, prompt: string, lessons: Lesson[]) {
  const system = 'Answer the supplied coding question using only the supplied context. Do not use tools. This is a draft, not a claim to have inspected or changed the repository. Return JSON with an answer string.';
  const schema = { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } };
  const context = lessons.map((l) => `[${l.id}] ${l.proposedAction}\nReason: ${l.learning}`).join('\n\n');
  const [baseline, withLessons] = await Promise.all([
    runner.complete({ system, user: prompt, schema }),
    runner.complete({ system: `${system}\n\nApproved Inner Thoughts lessons (apply only when relevant):\n${context}`, user: prompt, schema }),
  ]);
  const answer = (value: unknown): string => {
    if (!value || typeof value !== 'object' || !('answer' in value) || typeof value.answer !== 'string') throw new Error('Comparison returned an invalid answer.');
    return value.answer;
  };
  return {
    baseline: answer(baseline.json), withLessons: answer(withLessons.json),
    lessonIds: lessons.map((l) => l.id),
    models: { baseline: baseline.model, withLessons: withLessons.model },
    tokensIn: baseline.tokensIn + withLessons.tokensIn, tokensOut: baseline.tokensOut + withLessons.tokensOut,
    costUsd: baseline.costUsd === null || withLessons.costUsd === null ? null : baseline.costUsd + withLessons.costUsd,
  };
}
