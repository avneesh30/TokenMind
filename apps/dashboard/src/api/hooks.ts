import type { FloorReport, SessionLedger } from '@tokenmind/metrics';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { del, get, patch, post, qs } from './client.ts';
import type {
  CheckpointDetail,
  AnalyticsResponse,
  CapabilitiesResponse,
  Checkpoint,
  DiagnosticsLatest,
  LogicalConversation,
  MemoryCategory,
  MemoryRecord,
  MemorySearchResponse,
  ModelEntry,
  PhysicalSession,
  ProjectWithCount,
  SettingsResponse,
  StatusResponse,
  StoredEvent,
  Task,
} from './types.ts';

export const useStatus = () => useQuery({ queryKey: ['status'], queryFn: () => get<StatusResponse>('/api/v1/status'), refetchInterval: 15_000 });
export const useCapabilities = () => useQuery({ queryKey: ['capabilities'], queryFn: () => get<CapabilitiesResponse>('/api/v1/capabilities'), staleTime: 60_000 });
export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => get<{ projects: ProjectWithCount[] }>('/api/v1/projects') });

export const useProjectDetail = (id: string | null) =>
  useQuery({
    queryKey: ['projects', id],
    enabled: !!id,
    queryFn: () => get<{ project: ProjectWithCount; memoryCount: number; conversations: LogicalConversation[]; settings: SettingsResponse['effective'] }>(`/api/v1/projects/${id}`),
  });

export const useConversations = (projectId: string | null) =>
  useQuery({ queryKey: ['conversations', projectId], enabled: !!projectId, queryFn: () => get<{ conversations: LogicalConversation[] }>(`/api/v1/conversations${qs({ projectId })}`) });

export const useSessions = (projectId: string | null) =>
  useQuery({ queryKey: ['sessions', projectId], enabled: !!projectId, queryFn: () => get<{ sessions: PhysicalSession[] }>(`/api/v1/sessions${qs({ projectId })}`) });

export type LedgerAnswer = { sessionId: string } & ({ state: 'measured'; transcriptBytes: number; ledger: SessionLedger; notes: string[] } | { state: 'unknown'; reason: string });
/** The session's token ledger, read from its transcript by the service (no model call). */
export const useSessionLedger = (projectId: string | null, id: string | null) =>
  useQuery({ queryKey: ['ledger', projectId, id], enabled: !!projectId && !!id, queryFn: () => get<LedgerAnswer>(`/api/v1/sessions/${id}/ledger${qs({ projectId })}`), staleTime: 30_000 });

export type FloorAnswer = FloorReport & { projectId: string; reason: string | null; notes: string[] };
/** A project's fixed load per request by source, read from its sessions' transcripts (no model call). */
export const useProjectFloor = (projectId: string | null) =>
  useQuery({ queryKey: ['floor', projectId], enabled: !!projectId, queryFn: () => get<FloorAnswer>(`/api/v1/projects/${projectId}/floor`), staleTime: 60_000 });

export const useSessionDetail = (projectId: string | null, id: string | null) =>
  useQuery({
    queryKey: ['sessions', projectId, id],
    enabled: !!projectId && !!id,
    queryFn: () =>
      get<{
        session: PhysicalSession;
        transitions: Array<{ from: string; to: string; event: string; reason: string | null; createdAt: string }>;
        injections?: { tokensEstimate: number; records: number; kinds: string[]; compactionRestores?: number };
      }>(`/api/v1/sessions/${id}${qs({ projectId })}`),
  });

export const useEvents = (params: { projectId?: string | null; sessionId?: string | null; limit?: number }) =>
  useQuery({
    queryKey: ['events', params],
    placeholderData: keepPreviousData,
    queryFn: () => get<{ events: StoredEvent[]; nextCursor: number }>(`/api/v1/events${qs({ projectId: params.projectId, sessionId: params.sessionId, limit: params.limit ?? 200, order: 'desc' })}`),
  });

export const useMemory = (projectId: string | null, filters: { category?: MemoryCategory; status?: string }) =>
  useQuery({
    queryKey: ['memory', projectId, filters],
    enabled: !!projectId,
    placeholderData: keepPreviousData,
    queryFn: () => get<{ records: MemoryRecord[]; total: number; tokenMethod: string }>(`/api/v1/memory${qs({ projectId, ...filters, limit: 500 })}`),
  });

export const useMemoryDetail = (projectId: string | null, id: string | null) =>
  useQuery({
    queryKey: ['memory', projectId, 'detail', id],
    enabled: !!projectId && !!id,
    queryFn: () => get<{ record: MemoryRecord; sources: Array<Record<string, unknown>> }>(`/api/v1/memory/${id}${qs({ projectId })}`),
  });

export const useMemorySearch = (projectId: string | null, query: string) =>
  useQuery({
    queryKey: ['memory', projectId, 'search', query],
    enabled: !!projectId && query.trim().length > 0,
    placeholderData: keepPreviousData,
    queryFn: () => post<MemorySearchResponse>('/api/v1/memory/search', { projectId, query }),
  });

export const useTasks = (projectId: string | null) => useQuery({ queryKey: ['tasks', projectId], enabled: !!projectId, queryFn: () => get<{ tasks: Task[]; source: string }>(`/api/v1/tasks${qs({ projectId })}`) });
export const useCheckpoints = (projectId: string | null) =>
  useQuery({ queryKey: ['checkpoints', projectId], enabled: !!projectId, queryFn: () => get<{ checkpoints: Checkpoint[] }>(`/api/v1/checkpoints${qs({ projectId })}`) });
export const useModels = () => useQuery({ queryKey: ['models'], queryFn: () => get<{ models: ModelEntry[]; source: string }>('/api/v1/models') });
export const useAnalytics = (projectId: string | null, days: number) =>
  useQuery({ queryKey: ['analytics', projectId, days], placeholderData: keepPreviousData, queryFn: () => get<AnalyticsResponse>(`/api/v1/analytics${qs({ projectId, days })}`) });
export const useDiagnosticsLatest = () => useQuery({ queryKey: ['diagnostics'], queryFn: () => get<DiagnosticsLatest>('/api/v1/diagnostics/latest') });
export const useSettings = (projectId: string | null) => useQuery({ queryKey: ['settings', projectId], queryFn: () => get<SettingsResponse>(`/api/v1/settings${qs({ projectId })}`) });

/** Mutation that refreshes the given query keys only after the daemon confirms. */
export function useAction<TVars, TResult = unknown>(fn: (v: TVars) => Promise<TResult>, invalidate: unknown[][]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all(invalidate.map((k) => qc.invalidateQueries({ queryKey: k })));
    },
  });
}

export const actions = {
  attachProject: (v: { path: string; displayName?: string }) => post<{ project: ProjectWithCount; created: boolean }>('/api/v1/projects', v),
  renameProject: (v: { id: string; displayName: string }) => patch(`/api/v1/projects/${v.id}`, { displayName: v.displayName }),
  setProjectStatus: (v: { id: string; status: 'attached' | 'detached' }) => patch(`/api/v1/projects/${v.id}`, { status: v.status }),
  deleteProject: (v: { id: string }) => del(`/api/v1/projects/${v.id}${qs({ confirm: v.id })}`),
  createConversation: (v: { projectId: string; title: string }) => post('/api/v1/conversations', v),
  createMemory: (v: { projectId: string; category: MemoryCategory; summary: string; body: string; pinned: boolean }) => post('/api/v1/memory', v),
  updateMemory: (v: { projectId: string; id: string; summary?: string; body?: string; pinned?: boolean; status?: string }) => {
    const { id, ...body } = v;
    return patch(`/api/v1/memory/${id}`, body);
  },
  deleteMemory: (v: { projectId: string; id: string }) => del(`/api/v1/memory/${v.id}${qs({ projectId: v.projectId })}`),
  patchSettings: (v: { projectId: string | null; patch: Record<string, unknown> }) => patch('/api/v1/settings', v.projectId ? { projectId: v.projectId, patch: v.patch } : { patch: v.patch }),
  resetSettings: (v: { projectId: string | null }) => del(`/api/v1/settings${qs({ projectId: v.projectId })}`),
  runDiagnostics: () => post('/api/v1/integration/diagnostics'),
  reindexMemory: () => post<{ ok: boolean; durationMs: number }>('/api/v1/memory/reindex'),
  checkpointNow: (v: { projectId: string; sessionId: string }) => post<CheckpointDetail>('/api/v1/checkpoints', v),
  requestHandoff: (v: { projectId: string; sessionId: string }) => post<{ checkpointId: string; state: string; message: string }>(`/api/v1/sessions/${v.sessionId}/handoff`, { projectId: v.projectId }),
  cancelHandoff: (v: { projectId: string; sessionId: string }) => post<{ state: string; cancelled: boolean }>(`/api/v1/sessions/${v.sessionId}/handoff/cancel`, { projectId: v.projectId }),
};

/** One checkpoint with its validation and the continuation packet it gives a fresh session. */
export const fetchCheckpoint = (projectId: string, id: string) => get<CheckpointDetail>(`/api/v1/checkpoints/${encodeURIComponent(id)}${qs({ projectId })}`);
export const useCheckpointDetail = (projectId: string | null, id: string | null) =>
  useQuery({ queryKey: ['checkpoints', projectId, id], enabled: !!projectId && !!id, queryFn: () => fetchCheckpoint(projectId!, id!) });
