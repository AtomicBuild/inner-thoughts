// Compact, citeable view of a session for the LLM. Every line carries a short
// alias (e1, e2, …) that maps back to a real event id, so the model can cite
// evidence without copying UUIDs. Budgeted by characters, trimming tool output
// first and assistant prose second; developer messages are never dropped.
import type { Event, Session } from '@inner-thoughts/core';
import type { Signals } from './signals.js';
import { mainEvents, toolDetails } from './tool-details.js';

export interface Digest {
  text: string;
  aliases: Map<string, string>; // alias → event id
  truncated: boolean;
}

const BUDGET = 110_000;

function clip(s: string, n: number): string {
  const t = s.replace(/\s+\n/g, '\n').trim();
  return t.length > n ? `${t.slice(0, n)}… [+${t.length - n} chars]` : t;
}

function toolSummary(e: Event): string {
  const { input, command, files, raw } = toolDetails(e);
  if (command) return `${e.toolName} $ ${clip(command, 300)}`;
  if (files.length) return `${e.toolName} ${files.join(', ')} ${clip(raw, 600)}`;
  const f = input.file_path ?? input.path ?? input.notebook_path;
  if (typeof f === 'string') return `${e.toolName} ${f}`;
  if (typeof input.command === 'string') return `${e.toolName} $ ${clip(input.command, 160)}`;
  if (typeof input.pattern === 'string') return `${e.toolName} /${clip(input.pattern, 80)}/`;
  if (typeof input.prompt === 'string') return `${e.toolName} "${clip(input.prompt, 120)}"`;
  if (typeof input.description === 'string') return `${e.toolName} "${clip(input.description, 120)}"`;
  return `${e.toolName} ${clip(raw, 300)}`;
}

export function buildDigest(session: Session, events: Event[], signals: Signals): Digest {
  const aliases = new Map<string, string>();
  const main = mainEvents(events).filter((e) => !e.isMeta);
  type Line = { alias: string; kind: 'user' | 'assistant' | 'tool' | 'result' | 'system'; text: string; n: number };
  const lines: Line[] = [];
  let userN = 0;
  main.forEach((e, i) => {
    const alias = `e${i + 1}`;
    aliases.set(alias, e.id);
    switch (e.type) {
      case 'user_message':
        userN++;
        lines.push({ alias, kind: 'user', text: `USER #${userN}: ${clip(e.content, 2500)}`, n: userN });
        break;
      case 'assistant_message':
        lines.push({ alias, kind: 'assistant', text: `ASSISTANT: ${clip(e.content, 600)}`, n: userN });
        break;
      case 'tool_call':
        lines.push({ alias, kind: 'tool', text: `TOOL: ${toolSummary(e)}`, n: userN });
        break;
      case 'tool_result':
        lines.push({
          alias,
          kind: 'result',
          text: e.isError ? `RESULT(error): ${clip(e.content, 500)}` : `RESULT: ${clip(e.content, 160)}`,
          n: userN,
        });
        break;
      case 'system':
        lines.push({ alias, kind: 'system', text: `SYSTEM(${e.isError ? 'error' : 'warning'}): ${clip(e.content, 300)}`, n: userN });
        break;
    }
  });

  const header = [
    `Session ${session.id}`,
    `Agent: ${session.agent} ${session.agentVersion ?? ''} · model ${session.model ?? '?'} · repo ${session.repository ?? '?'} · branch ${session.gitBranch ?? '?'}`,
    `Started ${session.startedAt} · ${signals.durationMinutes} min · ${signals.userTurns} developer turns · ${signals.toolCalls} tool calls (${signals.toolErrors} errors, ${signals.rejectedToolCalls} rejected by developer, ${signals.repeatedErrors} repeated)`,
    `Developer corrections (heuristic): ${signals.userCorrections} · tests run ${signals.testsRun} (failed ${signals.testsFailed}) · planning ${signals.usedPlanMode ? 'yes' : 'no'} · subagents ${signals.subagents}`,
    `Files changed: ${signals.filesChanged.length ? signals.filesChanged.join(', ') : 'none'}`,
    `Token usage: ${signals.tokenUsageKnown ? `${signals.tokensIn} input / ${signals.tokensOut} output (reported records)` : 'unknown (not reported by source)'}`,
    '',
    'Each line starts with an alias like [e12]. Cite aliases as evidence.',
    '',
  ].join('\n');

  const render = (ls: Line[]) => header + ls.map((l) => `[${l.alias}] ${l.text}`).join('\n');
  let kept = lines;
  let truncated = false;
  if (render(kept).length > BUDGET) {
    truncated = true;
    kept = kept.map((l) => (l.kind === 'result' && !l.text.startsWith('RESULT(error)') ? { ...l, text: 'RESULT: …' } : l));
  }
  if (render(kept).length > BUDGET) {
    kept = kept.filter((l) => l.kind !== 'result');
  }
  if (render(kept).length > BUDGET) {
    kept = kept.map((l) => (l.kind === 'assistant' ? { ...l, text: clip(l.text, 200) } : l));
  }
  if (render(kept).length > BUDGET) {
    kept = kept.filter((l) => l.kind !== 'tool' && l.kind !== 'system');
  }
  let text = render(kept);
  // Developer messages alone can still exceed the budget: keep the start
  // (the task) and the end (how it finished), cut the middle.
  if (text.length > BUDGET) {
    const half = Math.floor((BUDGET - 200) / 2);
    const cut = text.length - 2 * half;
    text = `${text.slice(0, half)}\n… [${cut} chars of the middle of the session cut to fit the budget]\n${text.slice(-half)}`;
  }
  return { text, aliases, truncated };
}
