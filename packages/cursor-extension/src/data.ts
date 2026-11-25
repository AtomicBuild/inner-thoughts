// Typed wrappers over the CLI commands the panels need. Same commands the
// Claude Code mod uses: lessons, overview, review, asset, feedback, compare-vote.
import { exec, parseJsonLine, type CliSpec } from './cli.js';

export interface Lesson {
  id: string;
  assetType: string;
  proposedAction: string;
  learning: string;
  approval: string;
  feedback: string | null;
  sessionId: string;
  title: string | null;
  repository: string | null;
  startedAt: string;
}

export interface Pending {
  id: string;
  assetType: string;
  proposedAction: string;
  learning: string;
  sessionId: string;
  title: string | null;
  repository: string | null;
  startedAt: string;
}

export interface Overview {
  repository: string;
  scope: 'repo' | 'all';
  lessonsInPlay: number;
  totals: { sessions: number; analyzed: number; approved: number; pending: number; rejected: number };
  pending: Pending[];
  week: { weekStart: string; sessions: number; previousSessions: number; top: Array<{ category: string; count: number; previous: number; rootCause: string }>; text: string };
  weeks: Array<{ weekStart: string; sessions: number; friction: number }>;
  recent: Array<{ sessionId: string; title: string | null; repository: string | null; startedAt: string; task: string; learning: string; pending: number }>;
}

export type Verdict = 'approve' | 'reject' | 'pending';
export type Scope = 'repo' | 'all';

export class Journal {
  constructor(private cli: CliSpec) {}

  private async run(args: string[], opts: { cwd?: string; stdin?: string; timeoutMs?: number } = {}) {
    return exec(this.cli.command, [...this.cli.args, ...args], { timeoutMs: 60_000, ...opts });
  }

  async lessons(repo: string, includePending: boolean): Promise<Lesson[]> {
    const out = await this.run(['lessons', '--repo', repo, '--json', ...(includePending ? ['--include-pending'] : [])]);
    return parseJsonLine<{ lessons: Lesson[] }>(out.stdout).lessons;
  }

  async overview(repo: string, scope: Scope): Promise<Overview> {
    const out = await this.run(['overview', '--repo', repo, '--scope', scope, '--json']);
    return parseJsonLine<Overview>(out.stdout);
  }

  async review(id: string, verdict: Verdict): Promise<void> {
    await this.run(['review', id, verdict, '--json']);
  }

  async asset(id: string): Promise<{ filename: string; text: string }> {
    const out = await this.run(['asset', id, '--json']);
    return parseJsonLine<{ filename: string; text: string }>(out.stdout);
  }

  async feedback(id: string, value: 'useful' | 'incorrect' | 'completed' | 'none'): Promise<void> {
    await this.run(['feedback', id, value, '--json']);
  }

  async vote(payload: { winner: 'baseline' | 'lessons' | 'same'; lessonIds: string[]; prompt: string; repository: string; model: string; usage: unknown }): Promise<number> {
    const out = await this.run(['compare-vote'], { stdin: JSON.stringify(payload) });
    return parseJsonLine<{ marked?: number }>(out.stdout).marked ?? 0;
  }
}
