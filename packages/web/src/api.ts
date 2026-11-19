export interface SessionSummary {
  id: string; title: string | null; repository: string | null; agent: string; model: string | null;
  startedAt: string; endedAt: string; status: string; userMessages: number; toolCalls: number; toolErrors: number; tokensIn: number; tokensOut: number;
}
export interface Finding { text: string; evidence: string[] }
export interface JournalEntry {
  id: string; sessionId: string; task: string; successes: Finding[]; friction: Finding[]; improvements: Finding[];
  learning: string; suggestedAction: string | null; editedByUser: boolean;
}
export interface Recommendation {
  id: string; journalEntryId: string; proposedAction: string; assetType: string; approval: 'pending' | 'approved' | 'rejected';
  adoption: string | null; subsequentResult: string | null; feedback: 'useful' | 'incorrect' | 'completed' | null;
}
export interface Observation { id: string; sessionId: string; category: string; description: string; evidence: string[]; suspectedRootCause: string | null; confidence: number }
export interface Event {
  id: string; sessionId: string; type: string; role: string; timestamp: string; content: string; toolName: string | null; toolInput: string | null;
  isError: boolean; isMeta: boolean; isSidechain: boolean; agentId: string | null;
}
export interface Signals {
  userTurns: number; assistantTurns: number; toolCalls: number; toolErrors: number; rejectedToolCalls: number; repeatedErrors: number;
  userCorrections: number; filesChanged: string[]; testsRun: number; testsFailed: number; usedPlanMode: boolean; subagents: number;
  durationMinutes: number; tokensIn: number; tokensOut: number; complicated: boolean;
}
export interface SessionDetail {
  session: { id: string; title: string | null; repository: string | null; agent: string; model: string | null; gitBranch: string | null; startedAt: string; endedAt: string; status: string };
  signals: Signals;
  journal: { entry: JournalEntry; recommendations: Recommendation[]; observations: Observation[] } | null;
  analysis: { status: 'pending' | 'running' | 'done' | 'failed'; error: string | null } | null;
}
export interface Status { sessions: number; jobs: { pending: number; running: number; failed: number }; analyzing: string | null; consent: boolean; runner: string }
export interface AnalysisConfig {
  consent: { externalAnalysis: boolean }; excludedRepositories: string[];
}
export interface SearchHit { sessionId: string; title: string | null; startedAt: string; kind: 'event' | 'journal'; eventId: string | null; snippet: string }
export interface Patterns {
  weeks: Array<{ weekStart: string; sessions: number; categories: Array<{ category: string; rootCause: string | null; count: number; sessions: number }> }>;
  adoption: { total: number; approved: number; rejected: number; completed: number; useful: number; incorrect: number };
  allTime: Array<{ category: string; rootCause: string | null; count: number; sessions: number }>;
  reflection: { weekStart: string; text: string };
  previousReflection: { weekStart: string; text: string };
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { headers: { 'content-type': 'application/json' }, ...init });
  if (!r.ok) {
    const text = await r.text();
    let message = text;
    try { message = (JSON.parse(text) as { error?: string }).error ?? text; } catch { /* non-JSON error */ }
    throw new Error(message || `Request failed (${r.status})`);
  }
  return (await r.json()) as T;
}

export const api = {
  status: () => req<Status>('/api/status'),
  sessions: () => req<SessionSummary[]>('/api/sessions'),
  journal: () => req<Array<{ entryId: string; sessionId: string; title: string | null; repository: string | null; startedAt: string; task: string; learning: string }>>('/api/journal'),
  session: (id: string) => req<SessionDetail>(`/api/sessions/${id}`),
  events: (id: string, ids?: string[]) => req<Event[]>(`/api/sessions/${id}/events${ids ? `?ids=${ids.join(',')}` : ''}`),
  analyze: (id: string) => req<{ queued: boolean }>(`/api/sessions/${id}/analyze`, { method: 'POST' }),
  deleteSession: (id: string) => req<{ deleted: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  updateJournal: (entryId: string, patch: Partial<JournalEntry>) => req<{ ok: true }>(`/api/journal/${entryId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  updateRecommendation: (id: string, patch: { approval?: string; feedback?: string | null }) =>
    req<Recommendation>(`/api/recommendations/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  recommendations: () => req<Array<Recommendation & { sessionId: string; title: string | null; startedAt: string }>>('/api/recommendations'),
  asset: (id: string) => req<{ filename: string; text: string }>(`/api/recommendations/${id}/asset`),
  search: (q: string) => req<SearchHit[]>(`/api/search?q=${encodeURIComponent(q)}`),
  patterns: (weeks = 8) => req<Patterns>(`/api/patterns?weeks=${weeks}`),
  config: () => req<AnalysisConfig>('/api/config'),
  setConfig: (patch: { consent?: boolean; excludedRepositories?: string[] }) =>
    req<AnalysisConfig>('/api/config', { method: 'PATCH', body: JSON.stringify(patch) }),
};

export const fmtDate = (iso: string) => iso.slice(0, 16).replace('T', ' ');
export const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
