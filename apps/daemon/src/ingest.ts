import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { HookEventEnvelope, Project } from '@tokenmind/contracts';
import { canonicalJson, newId, nowIso, resolveWorkspace, sha256, TokenMindError, type WorkspaceIdentity } from '@tokenmind/core';
import type { PhysicalSession } from '@tokenmind/contracts';
import type { Store, StoredEvent } from '@tokenmind/storage';
import type { EventBus } from './bus.ts';
import { closeSession, HANDOFF_WINDOW_MS } from './handoff.ts';
import { sanitizeHookPayload } from './sanitize.ts';

export const CLAUDE_CODE_PROVIDER = 'claude-code';
const WORKSPACE_CACHE_MS = 60_000;

export interface IngestResult {
  accepted: boolean;
  duplicate: boolean;
  reason: string | null;
  eventId: string;
  seq: number | null;
  projectId: string | null;
  sessionId: string | null;
  latencyMs: number;
}

export interface IngestOptions {
  resolveWorkspace?: (cwd: string) => Promise<WorkspaceIdentity>;
  rootExists?: (p: string) => boolean;
}

/** Turns hook envelopes into stored events, projects and sessions (§4, §5). */
export class IngestService {
  private readonly store: Store;
  private readonly bus: EventBus;
  private readonly resolve: (cwd: string) => Promise<WorkspaceIdentity>;
  private readonly rootExists: (p: string) => boolean;
  private readonly wsCache = new Map<string, { ws: WorkspaceIdentity; at: number }>();

  constructor(store: Store, bus: EventBus, opts: IngestOptions = {}) {
    this.store = store;
    this.bus = bus;
    this.resolve = opts.resolveWorkspace ?? ((cwd) => resolveWorkspace(cwd));
    this.rootExists = opts.rootExists ?? existsSync;
  }

  async ingestHook(env: HookEventEnvelope): Promise<IngestResult> {
    const t0 = performance.now();
    const payload = env.payload;
    if (payload.hook_event_name !== env.hookEventName) {
      throw new TokenMindError('validation_error', 'hookEventName does not match payload.hook_event_name', 422);
    }
    const dedupeKey = sha256(canonicalJson({ h: env.hookEventName, p: payload }));
    const base = { eventId: env.eventId, latencyMs: 0 };

    const dup = this.store.events.findByIdOrKey(env.eventId, dedupeKey);
    if (dup) return { ...base, accepted: true, duplicate: true, reason: 'duplicate', seq: dup.seq, projectId: dup.projectId, sessionId: dup.sessionId, latencyMs: elapsed(t0) };

    let session = this.store.sessions.findByProviderId(CLAUDE_CODE_PROVIDER, payload.session_id);
    let project: Project;
    let ws: WorkspaceIdentity | null = null;
    let projectCreated = false;
    if (session) {
      project = this.store.projects.get(session.projectId);
    } else {
      ws = await this.workspace(payload.cwd);
      const up = this.store.projects.upsertFromWorkspace(ws, this.rootExists);
      project = up.project;
      projectCreated = up.created;
    }
    if (project.status === 'detached') {
      return { ...base, accepted: false, duplicate: false, reason: 'project_detached', seq: null, projectId: project.id, sessionId: null, latencyMs: elapsed(t0) };
    }

    const settings = this.store.settings.resolve(project.id);
    const sanitized = sanitizeHookPayload(payload, { storeContent: settings.memory.transcriptIndexing });
    const receivedAt = nowIso();
    const systemEvents: StoredEvent[] = [];

    const stored = this.store.db.tx(() => {
      if (projectCreated) systemEvents.push(this.systemEvent('project_attached', project.id, null, { rootPath: project.rootPath, isGit: project.isGit }));

      if (!session) {
        const reg = this.registerSession(project, payload, env, ws);
        session = reg.session;
        if (reg.created) systemEvents.push(this.systemEvent('session_registered', project.id, session.id, { startSource: session.startSource, sequence: session.sequence }));
      } else if (env.hookEventName === 'SessionStart' && (session.state === 'ENDED' || session.state === 'ARCHIVED_PREDECESSOR')) {
        session = this.store.sessions.register({ ...this.sessionInput(project, payload, env, null), logicalConversationId: session.logicalConversationId }).session;
        systemEvents.push(this.systemEvent('session_resumed', project.id, session.id, {}));
      }
      const s = session;

      const { inserted, event } = this.store.events.insert({
        id: env.eventId,
        dedupeKey,
        projectId: project.id,
        sessionId: s.id,
        type: 'hook',
        hookEventName: env.hookEventName,
        occurredAt: env.occurredAt,
        receivedAt,
        claudeCodeVersion: env.claudeCodeVersion ?? null,
        payload: sanitized,
      });
      if (!inserted) return { event, inserted };

      this.store.sessions.recordEvent(project.id, s.id, receivedAt);
      this.store.projects.touchActivity(project.id, receivedAt);
      this.store.conversations.touch(project.id, s.logicalConversationId, receivedAt);

      const model = typeof payload.model === 'string' ? payload.model : null;
      if (model && (env.hookEventName === 'SessionStart' || env.hookEventName === 'PostModelSwitch')) this.store.sessions.setModel(project.id, s.id, model);

      if (env.hookEventName === 'SessionEnd') {
        const reason = typeof payload.reason === 'string' ? payload.reason : null;
        const how = closeSession(this.store, project.id, s, reason, env.eventId, receivedAt);
        if (how === 'handoff') systemEvents.push(this.systemEvent('handoff_waiting_for_successor', project.id, s.id, { reason }));
        else if (how === 'ended') systemEvents.push(this.systemEvent('session_ended', project.id, s.id, { reason }));
      }
      // The successor's first prompt confirms the continuation (ACTIVE_SUCCESSOR → ACTIVE).
      if (env.hookEventName === 'UserPromptSubmit' && s.state === 'ACTIVE_SUCCESSOR') {
        this.store.sessions.applyTransition(project.id, s.id, 'CONTINUATION_CONFIRMED', `${env.eventId}:continued`, 'first prompt after the handoff');
      }
      return { event, inserted };
    });

    const latencyMs = elapsed(t0);
    // Handler latency as §8 means it: the hook client's run time (Node startup included) plus daemon processing.
    const handlerMs = env.client ? Math.round((env.client.elapsedMs + latencyMs) * 10) / 10 : latencyMs;
    if (stored.inserted) this.store.events.setLatency(stored.event.seq, handlerMs);
    for (const e of systemEvents) this.bus.publish(e);
    if (stored.inserted) this.bus.publish({ ...stored.event, handlerLatencyMs: handlerMs });

    return {
      accepted: true,
      duplicate: !stored.inserted,
      reason: stored.inserted ? null : 'duplicate',
      eventId: stored.event.id,
      seq: stored.event.seq,
      projectId: project.id,
      sessionId: session?.id ?? null,
      latencyMs,
    };
  }

  /** Attach a project explicitly (dashboard or CLI). */
  async attach(path: string, displayName?: string): Promise<{ project: Project; created: boolean; relocated: boolean }> {
    const ws = await this.resolve(path);
    const res = this.store.projects.upsertFromWorkspace(ws, this.rootExists, displayName);
    if (res.created) this.bus.publish(this.store.db.tx(() => this.systemEvent('project_attached', res.project.id, null, { rootPath: res.project.rootPath, isGit: res.project.isGit })));
    return res;
  }

  private sessionInput(project: Project, payload: HookEventEnvelope['payload'], env: HookEventEnvelope, ws: WorkspaceIdentity | null) {
    const isStart = env.hookEventName === 'SessionStart';
    return {
      projectId: project.id,
      provider: CLAUDE_CODE_PROVIDER,
      providerSessionId: payload.session_id,
      mode: 'native' as const,
      startSource: isStart ? (typeof payload.source === 'string' ? payload.source : 'startup') : 'observed_mid_session',
      model: typeof payload.model === 'string' ? payload.model : null,
      branch: ws?.branch ?? null,
      worktreePath: ws?.isWorktree ? ws.rootPath : null,
    };
  }

  private registerSession(project: Project, payload: HookEventEnvelope['payload'], env: HookEventEnvelope, ws: WorkspaceIdentity | null): { session: PhysicalSession; created: boolean } {
    const title =
      typeof payload.session_title === 'string' && payload.session_title.trim()
        ? payload.session_title.trim().slice(0, 200)
        : `Session ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
    const input = this.sessionInput(project, payload, env, ws);
    // A `/clear` right after a handoff-ready session closed continues that conversation (ADR 0004).
    if (env.hookEventName === 'SessionStart' && input.startSource === 'clear') {
      const since = new Date(Date.now() - HANDOFF_WINDOW_MS).toISOString();
      const pred = this.store.sessions.handoffPredecessor(project.id, input.worktreePath, since);
      if (pred) {
        return this.store.sessions.register({ ...input, logicalConversationId: pred.logicalConversationId, parentSessionId: pred.id, initialState: 'ACTIVE_SUCCESSOR' });
      }
    }
    const conversation = this.store.conversations.create(project.id, title);
    return this.store.sessions.register({ ...input, logicalConversationId: conversation.id });
  }

  private systemEvent(type: string, projectId: string, sessionId: string | null, payload: Record<string, unknown>): StoredEvent {
    const id = newId('evt');
    const at = nowIso();
    return this.store.events.insert({ id, dedupeKey: id, projectId, sessionId, type, hookEventName: null, occurredAt: at, receivedAt: at, claudeCodeVersion: null, payload }).event;
  }

  private async workspace(cwd: string): Promise<WorkspaceIdentity> {
    const hit = this.wsCache.get(cwd);
    if (hit && Date.now() - hit.at < WORKSPACE_CACHE_MS) return hit.ws;
    const ws = await this.resolve(cwd);
    this.wsCache.set(cwd, { ws, at: Date.now() });
    return ws;
  }
}

function elapsed(t0: number): number {
  return Math.round((performance.now() - t0) * 100) / 100;
}
