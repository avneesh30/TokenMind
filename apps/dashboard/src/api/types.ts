import type { LogicalConversation, PhysicalSession, Project, Settings } from '@tokenmind/contracts';

export type { LogicalConversation, PhysicalSession, Project, Settings };

export interface ProjectWithCount extends Project {
  memoryCount: number;
}

export interface StoredEvent {
  seq: number;
  id: string;
  projectId: string | null;
  sessionId: string | null;
  type: string;
  hookEventName: string | null;
  occurredAt: string;
  receivedAt: string;
  claudeCodeVersion: string | null;
  payload: Record<string, unknown>;
  handlerLatencyMs: number | null;
  injectedTokensEstimate: number | null;
}

export interface StatusResponse {
  demo?: boolean;
  daemon: { version: string; startedAt: string; uptimeMs: number; pid: number };
  schemaVersion: number;
  dataDir: string | null;
  projects: { total: number; attached: number };
  activeSessions: Array<PhysicalSession & { projectName: string; context: ContextStatus }>;
  events: { lastSeq: number; lastEventAt: string | null; byHook: Record<string, number> };
  telemetry: { contextOccupancy: string; state: ContextStatus['state']; percent: number | null; sampledAt: string | null; reason: string };
}

export interface ContextStatus {
  state: 'measured' | 'stale' | 'unknown';
  percent: number | null;
  source: 'statusline' | null;
  sampledAt: string | null;
  contextWindowSize: number | null;
  reason: string;
}

export interface CapabilitiesResponse {
  mode: string;
  adapters: Array<{ id: string; displayName: string; capabilities: Record<string, boolean> }>;
  features: Record<string, string>;
}

export type MemoryCategory = 'project_fact' | 'architecture' | 'convention' | 'decision' | 'checkpoint' | 'error_solution' | 'conversation';
export const MEMORY_CATEGORIES: MemoryCategory[] = ['project_fact', 'architecture', 'convention', 'decision', 'checkpoint', 'error_solution', 'conversation'];

export interface MemoryRecord {
  id: string;
  projectId: string;
  category: MemoryCategory;
  scope: string;
  summary: string;
  body: string;
  confidence: number;
  pinned: boolean;
  status: 'active' | 'invalidated' | 'superseded';
  supersededBy: string | null;
  createdAt: string;
  updatedAt: string;
  estimatedTokens: number;
  rank?: number;
}

export interface MemorySearchResponse {
  results: MemoryRecord[];
  preview: { budgetTokens: number; includedIds: string[]; estimatedTokens: number; method: string; note: string };
}

export interface CheckResult {
  id: string;
  title?: string;
  status: 'pass' | 'warn' | 'fail' | 'skip';
  message: string;
  fix?: string | null;
  durationMs: number;
}

export interface DiagnosticsLatest {
  latest: { runId: string; ranAt: string; results: CheckResult[] } | null;
}

export interface AnalyticsResponse {
  days: number;
  events: { byDay: Array<{ day: string; events: number }>; byHook: Array<{ hook: string; events: number }>; sessions: { total: number; ended: number; observedMidSession: number } };
  usage: { samples: number; sources: string[]; status: 'measured' | 'no_source' };
  overhead: null;
  savings: null;
  methodology: string;
}

export interface Task {
  id: string;
  title: string;
  status: string;
  nextAction: string | null;
  requirements: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Checkpoint {
  id: string;
  status: string;
  physicalSessionId: string;
  taskId: string | null;
  createdAt: string;
  claimedAt: string | null;
}

export interface CheckpointDetail {
  checkpoint: { id: string; status: string; physicalSessionId: string; logicalConversationId: string; createdAt: string; claimedAt: string | null; claimedBySessionId: string | null };
  valid: boolean;
  invalidReason: string | null;
  payload: { objective: string; nextAction: string | null; pendingSteps: string[]; relevantFiles: Array<{ path: string; note?: string | null }>; unresolvedErrors: string[] } | null;
  continuation: { text: string; tokens: number; truncated: boolean } | null;
}

export interface ModelEntry {
  id: string;
  displayName: string;
  tier: string;
  contextLimit: number | null;
  available: boolean;
  source: string;
  updatedAt: string;
}

export interface SettingsResponse {
  effective: Settings;
  globalPatch: Partial<Settings>;
  projectPatch: Partial<Settings> | null;
}
