import { newId } from '@tokenmind/core';
import { str, strOrNull, type Db } from './db.ts';

export type CheckpointStatus = 'pending' | 'claimed' | 'superseded' | 'invalid';

export interface StoredCheckpoint {
  id: string;
  projectId: string;
  logicalConversationId: string;
  physicalSessionId: string;
  taskId: string | null;
  payload: unknown;
  checksum: string;
  status: CheckpointStatus;
  claimedBySessionId: string | null;
  createdAt: string;
  claimedAt: string | null;
}

function toCheckpoint(r: Record<string, unknown>): StoredCheckpoint {
  let payload: unknown;
  try {
    payload = JSON.parse(str(r.payload_json));
  } catch {
    payload = null;
  }
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    logicalConversationId: str(r.logical_conversation_id),
    physicalSessionId: str(r.physical_session_id),
    taskId: strOrNull(r.task_id),
    payload,
    checksum: str(r.checksum),
    status: str(r.status) as CheckpointStatus,
    claimedBySessionId: strOrNull(r.claimed_by_session_id),
    createdAt: str(r.created_at),
    claimedAt: strOrNull(r.claimed_at),
  };
}

/** Checkpoints (§5, §6): stored atomically, one pending per conversation, claimed exactly once. */
export class CheckpointsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Saves a checkpoint and supersedes the conversation's older pending ones, in one transaction. */
  save(input: { projectId: string; logicalConversationId: string; physicalSessionId: string; taskId: string | null; payload: unknown; checksum: string; createdAt: string }): StoredCheckpoint {
    const id = newId('ckpt');
    this.db.tx(() => {
      this.db.run(
        `UPDATE checkpoints SET status = 'superseded' WHERE project_id = $p AND logical_conversation_id = $c AND status = 'pending'`,
        { p: input.projectId, c: input.logicalConversationId },
      );
      this.db.run(
        `INSERT INTO checkpoints (id, project_id, logical_conversation_id, physical_session_id, task_id, payload_json, checksum, status, created_at)
         VALUES ($id, $p, $c, $s, $t, $j, $sum, 'pending', $at)`,
        { id, p: input.projectId, c: input.logicalConversationId, s: input.physicalSessionId, t: input.taskId, j: JSON.stringify(input.payload), sum: input.checksum, at: input.createdAt },
      );
    });
    return this.get(input.projectId, id)!;
  }

  get(projectId: string, id: string): StoredCheckpoint | null {
    const r = this.db.get('SELECT * FROM checkpoints WHERE id = $id AND project_id = $p', { id, p: projectId });
    return r ? toCheckpoint(r) : null;
  }

  list(projectId: string, limit = 50): StoredCheckpoint[] {
    return this.db
      .all('SELECT * FROM checkpoints WHERE project_id = $p ORDER BY created_at DESC, rowid DESC LIMIT $l', { p: projectId, l: Math.min(Math.max(limit, 1), 500) })
      .map(toCheckpoint);
  }

  /** The newest pending checkpoint of a project, optionally of one session, created at or after `since`. */
  latestPending(projectId: string, opts: { sessionId?: string; since?: string } = {}): StoredCheckpoint | null {
    const where = ["project_id = $p", "status = 'pending'"];
    const params: Record<string, string> = { p: projectId };
    if (opts.sessionId) {
      where.push('physical_session_id = $s');
      params.s = opts.sessionId;
    }
    if (opts.since) {
      where.push('created_at >= $since');
      params.since = opts.since;
    }
    const r = this.db.get(`SELECT * FROM checkpoints WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT 1`, params);
    return r ? toCheckpoint(r) : null;
  }

  /** Claims a pending checkpoint for a successor session. True only for the one caller that won. */
  claim(projectId: string, id: string, sessionId: string, at: string): boolean {
    return (
      this.db.run(
        `UPDATE checkpoints SET status = 'claimed', claimed_by_session_id = $s, claimed_at = $at WHERE id = $id AND project_id = $p AND status = 'pending'`,
        { id, p: projectId, s: sessionId, at },
      ).changes === 1
    );
  }

  /** A handoff the person cancelled: its pending checkpoints are no longer offered to a successor. */
  supersedePending(projectId: string, sessionId: string): number {
    return this.db.run(`UPDATE checkpoints SET status = 'superseded' WHERE project_id = $p AND physical_session_id = $s AND status = 'pending'`, { p: projectId, s: sessionId }).changes;
  }

  markInvalid(projectId: string, id: string): void {
    this.db.run(`UPDATE checkpoints SET status = 'invalid' WHERE id = $id AND project_id = $p AND status = 'pending'`, { id, p: projectId });
  }
}
