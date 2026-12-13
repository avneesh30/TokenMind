import { NotFoundError, newId, nowIso } from '@tokenmind/core';
import { bool, num, str, strOrNull, type Db, type Row } from './db.ts';

export const MEMORY_CATEGORIES = ['project_fact', 'architecture', 'convention', 'decision', 'checkpoint', 'error_solution', 'conversation'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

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
}

function toMemory(r: Row): MemoryRecord {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    category: str(r.category) as MemoryCategory,
    scope: str(r.scope),
    summary: str(r.summary),
    body: str(r.body),
    confidence: num(r.confidence),
    pinned: bool(r.pinned),
    status: str(r.status) as MemoryRecord['status'],
    supersededBy: strOrNull(r.superseded_by),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

/** Turn free text into a safe FTS5 query: quoted terms joined with OR. */
export function toFtsQuery(text: string): string | null {
  const terms = (text.match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 16);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"`).join(' OR ');
}

export class MemoryRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  create(input: { projectId: string; category: MemoryCategory; summary: string; body?: string; confidence?: number; pinned?: boolean; scope?: string }): MemoryRecord {
    const id = newId('mem');
    const t = nowIso();
    this.db.run(
      `INSERT INTO memory_records (id, project_id, category, scope, summary, body, confidence, pinned, status, created_at, updated_at)
       VALUES ($id, $p, $c, $scope, $s, $b, $conf, $pin, 'active', $t, $t)`,
      {
        id,
        p: input.projectId,
        c: input.category,
        scope: input.scope ?? 'project',
        s: input.summary,
        b: input.body ?? '',
        conf: input.confidence ?? 1,
        pin: input.pinned ? 1 : 0,
        t,
      },
    );
    return this.get(input.projectId, id);
  }

  get(projectId: string, id: string): MemoryRecord {
    const r = this.db.get('SELECT * FROM memory_records WHERE id = $id AND project_id = $p', { id, p: projectId });
    if (!r) throw new NotFoundError('Memory record', id);
    return toMemory(r);
  }

  update(projectId: string, id: string, patch: { summary?: string; body?: string; pinned?: boolean; status?: MemoryRecord['status'] }): MemoryRecord {
    const cur = this.get(projectId, id);
    this.db.run(
      'UPDATE memory_records SET summary = $s, body = $b, pinned = $pin, status = $st, updated_at = $t WHERE id = $id AND project_id = $p',
      {
        s: patch.summary ?? cur.summary,
        b: patch.body ?? cur.body,
        pin: (patch.pinned ?? cur.pinned) ? 1 : 0,
        st: patch.status ?? cur.status,
        t: nowIso(),
        id,
        p: projectId,
      },
    );
    return this.get(projectId, id);
  }

  delete(projectId: string, id: string): void {
    const r = this.db.run('DELETE FROM memory_records WHERE id = $id AND project_id = $p', { id, p: projectId });
    if (r.changes === 0) throw new NotFoundError('Memory record', id);
  }

  /** Full-text search inside one project. Only active records; pinned first, then BM25 rank. */
  search(projectId: string, text: string, limit = 20): Array<MemoryRecord & { rank: number }> {
    const q = toFtsQuery(text);
    if (!q) return [];
    return this.db
      .all(
        `SELECT m.*, bm25(memory_fts) AS rank
           FROM memory_fts JOIN memory_records m ON m.rowid = memory_fts.rowid
          WHERE memory_fts MATCH $q AND m.project_id = $p AND m.status = 'active'
          ORDER BY m.pinned DESC, rank
          LIMIT $l`,
        { q, p: projectId, l: Math.min(Math.max(limit, 1), 200) },
      )
      .map((r) => ({ ...toMemory(r), rank: num(r.rank) }));
  }

  list(projectId: string, opts: { category?: MemoryCategory; status?: MemoryRecord['status']; limit?: number; offset?: number } = {}): MemoryRecord[] {
    const where = ['project_id = $p'];
    const params: Record<string, string | number> = { p: projectId, l: Math.min(Math.max(opts.limit ?? 100, 1), 500), o: Math.max(opts.offset ?? 0, 0) };
    if (opts.category) {
      where.push('category = $c');
      params.c = opts.category;
    }
    if (opts.status) {
      where.push('status = $s');
      params.s = opts.status;
    }
    return this.db
      .all(`SELECT * FROM memory_records WHERE ${where.join(' AND ')} ORDER BY pinned DESC, updated_at DESC LIMIT $l OFFSET $o`, params)
      .map(toMemory);
  }

  /** Where a record came from (§6 provenance). */
  addSource(input: { projectId: string; memoryId: string; sessionId?: string | null; eventId?: string | null; filePath?: string | null }): void {
    this.db.run(
      `INSERT INTO memory_sources (id, memory_id, project_id, session_id, event_id, file_path, created_at)
       VALUES ($id, $m, $p, $s, $e, $f, $t)`,
      { id: newId('msrc'), m: input.memoryId, p: input.projectId, s: input.sessionId ?? null, e: input.eventId ?? null, f: input.filePath ?? null, t: nowIso() },
    );
  }

  sources(projectId: string, memoryId: string): Array<{ sessionId: string | null; eventId: string | null; filePath: string | null; createdAt: string }> {
    return this.db
      .all('SELECT session_id, event_id, file_path, created_at FROM memory_sources WHERE project_id = $p AND memory_id = $m ORDER BY created_at', { p: projectId, m: memoryId })
      .map((r) => ({ sessionId: strOrNull(r.session_id), eventId: strOrNull(r.event_id), filePath: strOrNull(r.file_path), createdAt: str(r.created_at) }));
  }

  /** Active records of chosen categories, pinned first then newest; for building packets. */
  active(projectId: string, categories: readonly MemoryCategory[], limit = 200): MemoryRecord[] {
    if (categories.length === 0) return [];
    const params: Record<string, string | number> = { p: projectId, l: Math.min(Math.max(limit, 1), 500) };
    const names = categories.map((c, i) => {
      params[`c${i}`] = c;
      return `$c${i}`;
    });
    return this.db
      .all(`SELECT * FROM memory_records WHERE project_id = $p AND status = 'active' AND category IN (${names.join(', ')}) ORDER BY pinned DESC, updated_at DESC LIMIT $l`, params)
      .map(toMemory);
  }

  count(projectId: string): number {
    return num(this.db.get('SELECT COUNT(*) AS n FROM memory_records WHERE project_id = $p', { p: projectId })?.n ?? 0);
  }
}
