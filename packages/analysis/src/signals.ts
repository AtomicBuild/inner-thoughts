// Deterministic signals computed from events. No LLM here: these are the facts
// the analysis prompts receive and the numbers the weekly reflection counts.
import type { Event } from '@inner-thoughts/core';

export interface Signals {
  userTurns: number; // developer messages on the main thread, excluding harness-injected ones
  assistantTurns: number;
  toolCalls: number;
  toolErrors: number;
  rejectedToolCalls: number; // developer said no to a tool use
  repeatedErrors: number; // identical error payloads seen more than once
  userCorrections: number; // developer messages that read as a correction
  filesChanged: string[];
  testsRun: number;
  testsFailed: number;
  usedPlanMode: boolean;
  subagents: number;
  durationMinutes: number;
  tokensIn: number;
  tokensOut: number;
  // Heuristic for "complicated session": routes it to the stronger model
  complicated: boolean;
  // Nothing happened worth a journal entry (Q&A, one-off command): skip the LLM
  trivial: boolean;
}

const CORRECTION = /^\s*(n[aã]o\b|not?\b|nope|errado|wrong|calma|espera|stop\b|para\b|na verdade|actually|isso n[aã]o|that'?s not|n[aã]o era isso|not what i)/i;
const CORRECTION_ANYWHERE = /\b(n[aã]o (era|é) isso|n[aã]o foi isso que|you (misunderstood|got it wrong)|that'?s not what|desfa[zç]|reverte?|undo|revert|de novo n[aã]o)\b/i;
const TEST_COMMAND = /\b(pytest|npm (run )?test|pnpm (run )?test|yarn test|vitest|jest|go test|cargo test|mvn test|gradle test|rspec|phpunit|dotnet test|bun test)\b/;
const TEST_FAILURE = /\b(\d+ failed|FAILED|FAIL\b|Tests? failed|Error:|AssertionError|✗|×)/;
const REJECTED = /doesn't want to proceed|user rejected|was rejected|declined/i;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'StrReplace', 'apply_patch']);

// A developer message that reads as a correction of the agent. Shared with the dashboard.
export function isCorrection(text: string): boolean {
  return CORRECTION.test(text) || CORRECTION_ANYWHERE.test(text);
}

function normalizeError(s: string): string {
  return s.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function computeSignals(events: Event[]): Signals {
  const main = events.filter((e) => !e.isSidechain);
  const userMsgs = main.filter((e) => e.type === 'user_message' && !e.isMeta);
  const toolCalls = events.filter((e) => e.type === 'tool_call');
  const results = events.filter((e) => e.type === 'tool_result');
  const callById = new Map(toolCalls.map((c) => [c.toolUseId, c]));

  const errorCounts = new Map<string, number>();
  let toolErrors = 0;
  let rejected = 0;
  let testsRun = 0;
  let testsFailed = 0;
  for (const r of results) {
    if (r.isError) {
      toolErrors++;
      if (REJECTED.test(r.content)) rejected++;
      const k = normalizeError(r.content);
      errorCounts.set(k, (errorCounts.get(k) ?? 0) + 1);
    }
    const call = r.toolUseId ? callById.get(r.toolUseId) : undefined;
    if (call && call.toolName === 'Bash' && call.toolInput && TEST_COMMAND.test(call.toolInput)) {
      testsRun++;
      if (r.isError || TEST_FAILURE.test(r.content)) testsFailed++;
    }
  }
  const repeatedErrors = [...errorCounts.values()].filter((n) => n > 1).length;

  const files = new Set<string>();
  for (const c of toolCalls) {
    if (!c.toolName || !EDIT_TOOLS.has(c.toolName) || !c.toolInput) continue;
    try {
      const input = JSON.parse(c.toolInput) as { file_path?: string; path?: string; notebook_path?: string };
      const f = input.file_path ?? input.path ?? input.notebook_path;
      if (f) files.add(f);
    } catch {
      // tool input is not JSON; ignore
    }
  }

  const userCorrections = userMsgs.filter((m) => isCorrection(m.content)).length;
  const usedPlanMode = toolCalls.some((c) => c.toolName === 'EnterPlanMode' || c.toolName === 'ExitPlanMode' || c.toolName === 'CreatePlan');
  const subagents = new Set(events.filter((e) => e.agentId).map((e) => e.agentId)).size;
  const first = events[0]?.timestamp;
  const last = events[events.length - 1]?.timestamp;
  const durationMinutes = first && last ? Math.round((Date.parse(last) - Date.parse(first)) / 60000) : 0;
  const tokensIn = events.reduce((a, e) => a + (e.tokensIn ?? 0) + (e.tokensCacheRead ?? 0) + (e.tokensCacheCreate ?? 0), 0);
  const tokensOut = events.reduce((a, e) => a + (e.tokensOut ?? 0), 0);

  const complicated =
    userMsgs.length >= 8 || userCorrections >= 2 || toolErrors >= 5 || repeatedErrors >= 1 || testsFailed >= 2 || durationMinutes >= 90;
  const trivial =
    toolCalls.length === 0 || (toolCalls.length < 3 && toolErrors === 0 && rejected === 0 && userCorrections === 0 && files.size === 0);

  return {
    userTurns: userMsgs.length,
    assistantTurns: main.filter((e) => e.type === 'assistant_message').length,
    toolCalls: toolCalls.length,
    toolErrors,
    rejectedToolCalls: rejected,
    repeatedErrors,
    userCorrections,
    filesChanged: [...files].sort(),
    testsRun,
    testsFailed,
    usedPlanMode,
    subagents,
    durationMinutes,
    tokensIn,
    tokensOut,
    complicated,
    trivial,
  };
}
