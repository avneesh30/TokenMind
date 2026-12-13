import { newId, nowIso } from '@tokenmind/core';
import { num, str, strOrNull, type Db } from './db.ts';

/** What TokenMind put into model context. It wrote the text, so it knows each injection exactly (§9). */
export const INJECTION_KINDS = ['startup_memory', 'continuation', 'compaction', 'prompt_memory'] as const;
export type InjectionKind = (typeof INJECTION_KINDS)[number];

export interface Injection {
  id: string;
  projectId: string;
  sessionId: string | null;
  eventId: string | null;
  kind: InjectionKind;
  tokensEstimate: number;
  recordIds: string[];
  createdAt: string;
}

export class InjectionsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  record(input: { projectId: string; sessionId: string | null; eventId?: string | null; kind: InjectionKind; tokensEstimate: number; recordIds: string[] }): Injection {
    const id = newId('inj');
    const t = nowIso();
    this.db.run(
      `INSERT INTO injections (id, project_id, session_id, event_id, kind, tokens_estimate, record_ids_json, created_at)
       VALUES ($id, $p, $s, $e, $k, $t, $r, $c)`,
      { id, p: input.projectId, s: input.sessionId, e: input.eventId ?? null, k: input.kind, t: input.tokensEstimate, r: JSON.stringify(input.recordIds), c: t },
    );
    return { id, projectId: input.projectId, sessionId: input.sessionId, eventId: input.eventId ?? null, kind: input.kind, tokensEstimate: input.tokensEstimate, recordIds: input.recordIds, createdAt: t };
  }

  forSession(projectId: string, sessionId: string): Injection[] {
    return this.db
      .all('SELECT * FROM injections WHERE project_id = $p AND session_id = $s ORDER BY created_at', { p: projectId, s: sessionId })
      .map((r) => ({
        id: str(r.id),
        projectId: str(r.project_id),
        sessionId: strOrNull(r.session_id),
        eventId: strOrNull(r.event_id),
        kind: str(r.kind) as InjectionKind,
        tokensEstimate: num(r.tokens_estimate),
        recordIds: parseIds(str(r.record_ids_json)),
        createdAt: str(r.created_at),
      }));
  }

  /** Estimated tokens injected into one physical session, and the records already used there. */
  sessionTotals(projectId: string, sessionId: string): { tokens: number; recordIds: Set<string>; kinds: Set<InjectionKind> } {
    const rows = this.forSession(projectId, sessionId);
    return {
      tokens: rows.reduce((n, r) => n + r.tokensEstimate, 0),
      recordIds: new Set(rows.flatMap((r) => r.recordIds)),
      kinds: new Set(rows.map((r) => r.kind)),
    };
  }

  /** Estimated tokens injected into a project since a time, for overhead reports. */
  projectTokensSince(projectId: string, sinceIso: string): number {
    return num(this.db.get('SELECT COALESCE(SUM(tokens_estimate), 0) AS n FROM injections WHERE project_id = $p AND created_at >= $t', { p: projectId, t: sinceIso })?.n ?? 0);
  }
}

function parseIds(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
