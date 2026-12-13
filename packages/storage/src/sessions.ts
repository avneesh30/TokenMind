import type { Mode, PhysicalSession, SessionState } from '@tokenmind/contracts';
import { NotFoundError, newId, nextState, nowIso, type SessionEvent } from '@tokenmind/core';
import { num, str, strOrNull, type Db, type Row } from './db.ts';

function toSession(r: Row): PhysicalSession {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    logicalConversationId: str(r.logical_conversation_id),
    providerSessionId: str(r.provider_session_id),
    provider: str(r.provider),
    mode: str(r.mode) as Mode,
    state: str(r.state) as SessionState,
    sequence: num(r.sequence),
    parentSessionId: strOrNull(r.parent_session_id),
    model: strOrNull(r.model),
    branch: strOrNull(r.branch),
    startSource: strOrNull(r.start_source),
    startedAt: str(r.started_at),
    endedAt: strOrNull(r.ended_at),
    endReason: strOrNull(r.end_reason),
    lastEventAt: strOrNull(r.last_event_at),
    eventCount: num(r.event_count),
  };
}

export interface RegisterSessionInput {
  projectId: string;
  logicalConversationId: string;
  provider: string;
  providerSessionId: string;
  mode: Mode;
  startSource: string | null;
  model: string | null;
  branch: string | null;
  worktreePath: string | null;
  parentSessionId?: string | null;
  initialState?: SessionState;
}

export interface TransitionResult {
  session: PhysicalSession;
  applied: boolean;
  from: SessionState;
  to: SessionState;
}

export class SessionsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Idempotent per provider session id. A resumed session that had ended becomes ACTIVE again. */
  register(input: RegisterSessionInput): { session: PhysicalSession; created: boolean } {
    return this.db.tx(() => {
      const existing = this.db.get('SELECT * FROM physical_sessions WHERE provider = $pv AND provider_session_id = $ps', {
        pv: input.provider,
        ps: input.providerSessionId,
      });
      if (existing) {
        // A resumed session that had ended, or a predecessor someone resumes after a handoff, is live again.
        if (str(existing.state) === 'ENDED' || str(existing.state) === 'ARCHIVED_PREDECESSOR') {
          this.db.run("UPDATE physical_sessions SET state = 'ACTIVE', ended_at = NULL, end_reason = NULL WHERE id = $id", { id: str(existing.id) });
        }
        return { session: this.get(input.projectId, str(existing.id)), created: false };
      }
      const seqRow = this.db.get<{ s: number | null }>('SELECT MAX(sequence) AS s FROM physical_sessions WHERE logical_conversation_id = $c', {
        c: input.logicalConversationId,
      });
      const id = newId('ses');
      this.db.run(
        `INSERT INTO physical_sessions
           (id, project_id, logical_conversation_id, provider, provider_session_id, mode, state, sequence, parent_session_id,
            model, branch, worktree_path, start_source, started_at)
         VALUES ($id, $p, $c, $pv, $ps, $m, $st, $seq, $parent, $model, $branch, $wt, $src, $t)`,
        {
          id,
          p: input.projectId,
          c: input.logicalConversationId,
          pv: input.provider,
          ps: input.providerSessionId,
          m: input.mode,
          st: input.initialState ?? 'ACTIVE',
          seq: Number(seqRow?.s ?? 0) + 1,
          parent: input.parentSessionId ?? null,
          model: input.model,
          branch: input.branch,
          wt: input.worktreePath,
          src: input.startSource,
          t: nowIso(),
        },
      );
      return { session: this.get(input.projectId, id), created: true };
    });
  }

  get(projectId: string, id: string): PhysicalSession {
    const r = this.db.get('SELECT * FROM physical_sessions WHERE id = $id AND project_id = $p', { id, p: projectId });
    if (!r) throw new NotFoundError('Session', id);
    return toSession(r);
  }

  /** Lookup by id without a project scope, for routing a request to its project. */
  findAnyById(id: string): PhysicalSession | null {
    const r = this.db.get('SELECT * FROM physical_sessions WHERE id = $id', { id });
    return r ? toSession(r) : null;
  }

  findByProviderId(provider: string, providerSessionId: string): PhysicalSession | null {
    const r = this.db.get('SELECT * FROM physical_sessions WHERE provider = $pv AND provider_session_id = $ps', { pv: provider, ps: providerSessionId });
    return r ? toSession(r) : null;
  }

  listByProject(projectId: string, limit = 100): PhysicalSession[] {
    return this.db
      .all('SELECT * FROM physical_sessions WHERE project_id = $p ORDER BY started_at DESC LIMIT $l', { p: projectId, l: limit })
      .map(toSession);
  }

  listByConversation(projectId: string, conversationId: string): PhysicalSession[] {
    return this.db
      .all('SELECT * FROM physical_sessions WHERE project_id = $p AND logical_conversation_id = $c ORDER BY sequence', { p: projectId, c: conversationId })
      .map(toSession);
  }

  recordEvent(projectId: string, id: string, at: string): void {
    this.db.run('UPDATE physical_sessions SET event_count = event_count + 1, last_event_at = $t WHERE id = $id AND project_id = $p', { t: at, id, p: projectId });
  }

  setModel(projectId: string, id: string, model: string): void {
    this.db.run('UPDATE physical_sessions SET model = $m WHERE id = $id AND project_id = $p', { m: model, id, p: projectId });
  }

  markEnded(projectId: string, id: string, reason: string | null, transitionId: string): TransitionResult {
    return this.db.tx(() => {
      const res = this.applyTransition(projectId, id, 'END', transitionId, reason);
      if (res.applied) {
        this.db.run('UPDATE physical_sessions SET ended_at = $t, end_reason = $r WHERE id = $id', { t: nowIso(), r: reason, id });
      }
      return { ...res, session: this.get(projectId, id) };
    });
  }

  /** Record that Claude Code closed the session (SessionEnd) while its handoff carries on in the state machine. */
  markClosed(projectId: string, id: string, reason: string | null, at: string = nowIso()): void {
    this.db.run('UPDATE physical_sessions SET ended_at = $t, end_reason = $r WHERE id = $id AND project_id = $p', { t: at, r: reason, id, p: projectId });
  }

  /**
   * The session a `/clear` successor continues: closed for `clear` since `since`, waiting for its successor,
   * in the same project and worktree. The most recent one wins.
   */
  handoffPredecessor(projectId: string, worktreePath: string | null, since: string): PhysicalSession | null {
    const r = this.db.get(
      `SELECT * FROM physical_sessions WHERE project_id = $p AND state = 'STARTING_SUCCESSOR' AND end_reason = 'clear'
         AND worktree_path IS $wt AND ended_at >= $since ORDER BY ended_at DESC, rowid DESC LIMIT 1`,
      { p: projectId, wt: worktreePath, since },
    );
    return r ? toSession(r) : null;
  }

  /**
   * Persist a state transition atomically. Replaying the same transitionId is a no-op,
   * so duplicate hook deliveries cannot advance the state twice.
   */
  applyTransition(projectId: string, id: string, event: SessionEvent, transitionId: string, reason: string | null = null): TransitionResult {
    return this.db.tx(() => {
      const prior = this.db.get('SELECT from_state, to_state FROM state_transitions WHERE id = $tid', { tid: transitionId });
      if (prior) {
        return { session: this.get(projectId, id), applied: false, from: str(prior.from_state) as SessionState, to: str(prior.to_state) as SessionState };
      }
      const session = this.get(projectId, id);
      const to = nextState(session.state, event);
      this.db.run('UPDATE physical_sessions SET state = $s WHERE id = $id', { s: to, id });
      this.db.run(
        `INSERT INTO state_transitions (id, project_id, session_id, from_state, to_state, event, reason, created_at)
         VALUES ($tid, $p, $id, $from, $to, $e, $r, $t)`,
        { tid: transitionId, p: projectId, id, from: session.state, to, e: event, r: reason, t: nowIso() },
      );
      return { session: this.get(projectId, id), applied: true, from: session.state, to };
    });
  }

  transitions(projectId: string, id: string): Array<{ from: string; to: string; event: string; reason: string | null; createdAt: string }> {
    return this.db
      .all('SELECT * FROM state_transitions WHERE session_id = $id AND project_id = $p ORDER BY created_at, rowid', { id, p: projectId })
      .map((r) => ({ from: str(r.from_state), to: str(r.to_state), event: str(r.event), reason: strOrNull(r.reason), createdAt: str(r.created_at) }));
  }
}
