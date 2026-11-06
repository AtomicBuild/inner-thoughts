// Agent-independent data model (PRD section 5B).
// Adapters produce NormalizedSession; everything downstream only knows these types.
import { z } from 'zod';

export const AgentId = z.enum(['claude-code', 'codex', 'cursor']);
export type AgentId = z.infer<typeof AgentId>;

export const EventType = z.enum([
  'user_message',
  'assistant_message',
  'tool_call',
  'tool_result',
  'system',
]);
export type EventType = z.infer<typeof EventType>;

export const Role = z.enum(['user', 'assistant', 'system']);
export type Role = z.infer<typeof Role>;

export const Event = z.object({
  id: z.string(),
  sessionId: z.string(),
  type: EventType,
  role: Role,
  timestamp: z.string(), // ISO 8601
  content: z.string(),
  parentId: z.string().nullable().default(null),
  // Tool calls / results
  toolName: z.string().nullable().default(null),
  toolInput: z.string().nullable().default(null), // JSON string
  toolUseId: z.string().nullable().default(null),
  isError: z.boolean().default(false),
  // Messages injected by the harness (slash-command output, hand-backs), not typed by the developer
  isMeta: z.boolean().default(false),
  // Subagent transcripts
  isSidechain: z.boolean().default(false),
  agentId: z.string().nullable().default(null),
  // Usage, attributed once per API message
  model: z.string().nullable().default(null),
  tokensIn: z.number().int().nullable().default(null),
  tokensOut: z.number().int().nullable().default(null),
  tokensCacheRead: z.number().int().nullable().default(null),
  tokensCacheCreate: z.number().int().nullable().default(null),
});
export type Event = z.infer<typeof Event>;

export const SessionStatus = z.enum(['captured', 'analyzed']);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const Session = z.object({
  id: z.string(),
  developer: z.string(),
  repository: z.string().nullable().default(null), // cwd of the session
  agent: AgentId,
  agentVersion: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  title: z.string().nullable().default(null),
  gitBranch: z.string().nullable().default(null),
  startedAt: z.string(),
  endedAt: z.string(),
  outcome: z.string().nullable().default(null), // filled by GitHub integration (P1)
  status: SessionStatus.default('captured'),
  sourcePath: z.string(),
});
export type Session = z.infer<typeof Session>;

export const NormalizedSession = z.object({
  session: Session,
  events: z.array(Event),
});
export type NormalizedSession = z.infer<typeof NormalizedSession>;

export const RootCause = z.enum(['developer', 'agent', 'environment']);
export type RootCause = z.infer<typeof RootCause>;

export const Observation = z.object({
  id: z.string(),
  sessionId: z.string(),
  category: z.string(),
  description: z.string(),
  evidence: z.array(z.string()), // event ids
  suspectedRootCause: RootCause.nullable().default(null),
  confidence: z.number().min(0).max(1),
});
export type Observation = z.infer<typeof Observation>;

// A journal finding always points at the exchanges that support it.
export const Finding = z.object({
  text: z.string(),
  evidence: z.array(z.string()).default([]), // event ids
});
export type Finding = z.infer<typeof Finding>;

export const JournalEntry = z.object({
  id: z.string(),
  sessionId: z.string(),
  task: z.string(),
  successes: z.array(Finding),
  friction: z.array(Finding),
  improvements: z.array(Finding),
  learning: z.string(),
  suggestedAction: z.string().nullable().default(null),
  editedByUser: z.boolean().default(false),
});
export type JournalEntry = z.infer<typeof JournalEntry>;

export const AssetType = z.enum(['personal_guideline', 'project_rule', 'skill', 'checklist', 'team_learning']);
export type AssetType = z.infer<typeof AssetType>;
export const Approval = z.enum(['pending', 'approved', 'rejected']);
export type Approval = z.infer<typeof Approval>;
export const Feedback = z.enum(['useful', 'incorrect', 'completed']);
export type Feedback = z.infer<typeof Feedback>;

export const Recommendation = z.object({
  id: z.string(),
  journalEntryId: z.string(),
  proposedAction: z.string(),
  assetType: AssetType,
  approval: Approval.default('pending'),
  adoption: z.string().nullable().default(null),
  subsequentResult: z.string().nullable().default(null),
  feedback: Feedback.nullable().default(null),
});
export type Recommendation = z.infer<typeof Recommendation>;
