// State contract of the inner-thoughts mod (Claude Code function hooks).

export type Lesson = {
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
};

export type Lessons = {
  repository: string;
  items: Lesson[];
  // Why there are no lessons, when the CLI could not be read.
  error: string | null;
  loadedAt: string;
};

export type Answer = {
  text: string;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
};

export type Compare = {
  prompt: string;
  model: string;
  lessonIds: string[];
  status: 'running' | 'done' | 'failed';
  error: string | null;
  baseline: Answer | null;
  withLessons: Answer | null;
  vote: 'baseline' | 'lessons' | 'same' | null;
  // After the vote, the picked answer can be handed to the agent: submitted
  // as a prompt or put in the prompt box. Null until one of those happened.
  handedOff: 'submitted' | 'filled' | null;
  startedAt: string;
};


// A recommendation the developer has not reviewed yet.
export type PendingRecommendation = {
  id: string;
  assetType: string;
  proposedAction: string;
  learning: string;
  sessionId: string;
  title: string | null;
  repository: string | null;
  startedAt: string;
};

export type RecentEntry = {
  sessionId: string;
  title: string | null;
  repository: string | null;
  startedAt: string;
  task: string;
  learning: string;
  pending: number;
};

export type WeekPoint = { weekStart: string; sessions: number; friction: number };

// What `inner-thoughts overview --json` answers: the /inner pane's data.
export type Overview = {
  repository: string;
  scope: 'repo' | 'all';
  generatedAt: string;
  lessonsInPlay: number;
  totals: { sessions: number; analyzed: number; approved: number; pending: number; rejected: number };
  pending: PendingRecommendation[];
  week: {
    weekStart: string;
    sessions: number;
    previousSessions: number;
    top: Array<{ category: string; count: number; previous: number; rootCause: string }>;
    text: string;
  };
  weeks: WeekPoint[];
  recent: RecentEntry[];
  // Why the pane is empty, when the CLI could not be read.
  error: string | null;
  loadedAt: string;
};

declare module 'claude-code' {
  interface PluginState {
    'inner-thoughts': {
      lessons: Shaped<Lessons | null>;
      compare: Shaped<Compare | null>;
      isBandHidden: boolean;
      overview: Shaped<Overview | null>;
      // Which repositories the /inner pane shows: the session's, or every one.
      overviewScope: 'repo' | 'all';
      // The Learning Inbox cards (/inner) whose lesson is expanded to show the
      // reason behind the recommendation.
      expandedIds: string[];
      // Whether the Learning Inbox lists every recommendation instead of the
      // first three (focus view).
      isInboxExpanded: boolean;
    };
  }
}
