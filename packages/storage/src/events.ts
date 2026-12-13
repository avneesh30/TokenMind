import { num, str, strOrNull, type Db, type Row } from './db.ts';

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
  payload: unknown;
  handlerLatencyMs: number | null;
  injectedTokensEstimate: number | null;
}

export interface NewEvent {
  id: string;
  dedupeKey: string;
  projectId: string | null;
  sessionId: string | null;
  type: string;
  hookEventName: string | null;
  occurredAt: string;
  receivedAt: string;
  claudeCodeVersion: string | null;
  /** Must already be redacted. */
  payload: unknown;
  handlerLatencyMs?: number | null;
  injectedTokensEstimate?: number | null;
}

function toEvent(r: Row): StoredEvent {
  return {
    seq: num(r.seq),
    id: str(r.id),
    projectId: strOrNull(r.project_id),
    sessionId: strOrNull(r.session_id),
    type: str(r.type),
    hookEventName: strOrNull(r.hook_event_name),
    occurredAt: str(r.occurred_at),
    receivedAt: str(r.received_at),
    claudeCodeVersion: strOrNull(r.claude_code_version),
    payload: JSON.parse(str(r.payload_json)),
    handlerLatencyMs: r.handler_latency_ms === null ? null : num(r.handler_latency_ms),
    injectedTokensEstimate: r.injected_tokens_estimate === null ? null : num(r.injected_tokens_estimate),
  };
}

export class EventsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Insert once. A repeated id or dedupe key returns the existing event with inserted=false. */
  insert(e: NewEvent): { inserted: boolean; event: StoredEvent } {
    const r = this.db.run(
      `INSERT INTO events (id, dedupe_key, project_id, session_id, type, hook_event_name, occurred_at, received_at,
                           claude_code_version, payload_json, handler_latency_ms, injected_tokens_estimate)
       VALUES ($id, $dk, $p, $s, $type, $hook, $occ, $rec, $ver, $payload, $lat, $inj)
       ON CONFLICT DO NOTHING`,
      {
        id: e.id,
        dk: e.dedupeKey,
        p: e.projectId,
        s: e.sessionId,
        type: e.type,
        hook: e.hookEventName,
        occ: e.occurredAt,
        rec: e.receivedAt,
        ver: e.claudeCodeVersion,
        payload: JSON.stringify(e.payload ?? null),
        lat: e.handlerLatencyMs ?? null,
        inj: e.injectedTokensEstimate ?? null,
      },
    );
    const row = this.db.get('SELECT * FROM events WHERE id = $id OR dedupe_key = $dk ORDER BY seq LIMIT 1', { id: e.id, dk: e.dedupeKey });
    if (!row) throw new Error('event insert failed');
    return { inserted: r.changes > 0, event: toEvent(row) };
  }

  /** Events after a cursor, oldest first. Scope to a project to keep isolation. */
  listAfter(cursor: number, opts: { projectId?: string; sessionId?: string; limit?: number } = {}): StoredEvent[] {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
    const where = ['seq > $c'];
    const params: Record<string, string | number> = { c: cursor, l: limit };
    if (opts.projectId) {
      where.push('project_id = $p');
      params.p = opts.projectId;
    }
    if (opts.sessionId) {
      where.push('session_id = $s');
      params.s = opts.sessionId;
    }
    return this.db.all(`SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY seq LIMIT $l`, params).map(toEvent);
  }

  /** Newest events first, optionally before a cursor (for paging back). */
  listLatest(opts: { projectId?: string; sessionId?: string; before?: number; limit?: number } = {}): StoredEvent[] {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
    const where = ['1 = 1'];
    const params: Record<string, string | number> = { l: limit };
    if (opts.before !== undefined) {
      where.push('seq < $b');
      params.b = opts.before;
    }
    if (opts.projectId) {
      where.push('project_id = $p');
      params.p = opts.projectId;
    }
    if (opts.sessionId) {
      where.push('session_id = $s');
      params.s = opts.sessionId;
    }
    return this.db.all(`SELECT * FROM events WHERE ${where.join(' AND ')} ORDER BY seq DESC LIMIT $l`, params).map(toEvent);
  }

  findByIdOrKey(id: string, dedupeKey: string): StoredEvent | null {
    const row = this.db.get('SELECT * FROM events WHERE id = $id OR dedupe_key = $dk ORDER BY seq LIMIT 1', { id, dk: dedupeKey });
    return row ? toEvent(row) : null;
  }

  setLatency(seq: number, latencyMs: number): void {
    this.db.run('UPDATE events SET handler_latency_ms = $l WHERE seq = $s', { l: latencyMs, s: seq });
  }

  latestSeq(): number {
    return Number(this.db.get<{ s: number | null }>('SELECT MAX(seq) AS s FROM events')?.s ?? 0);
  }

  latestAt(projectId?: string): string | null {
    const r = projectId
      ? this.db.get<{ t: string | null }>('SELECT MAX(received_at) AS t FROM events WHERE project_id = $p', { p: projectId })
      : this.db.get<{ t: string | null }>('SELECT MAX(received_at) AS t FROM events');
    return r?.t ?? null;
  }

  /** Hook events only; TokenMind's own system events (project_attached, session_registered, …) are not hooks. */
  countByHook(projectId?: string): Record<string, number> {
    const rows = projectId
      ? this.db.all("SELECT hook_event_name AS h, COUNT(*) AS n FROM events WHERE type = 'hook' AND project_id = $p GROUP BY hook_event_name", { p: projectId })
      : this.db.all("SELECT hook_event_name AS h, COUNT(*) AS n FROM events WHERE type = 'hook' GROUP BY hook_event_name");
    return Object.fromEntries(rows.map((r) => [String(r.h ?? 'unknown'), num(r.n)]));
  }
}
