import { newId, nowIso } from '@tokenmind/core';
import { num, str, strOrNull, type Db, type Row } from './db.ts';

/** Read-only and small write queries for screens that have no dedicated repository yet. */
export class QueriesRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  tasks(projectId: string): Array<{ id: string; title: string; status: string; nextAction: string | null; requirements: string[]; createdAt: string; updatedAt: string }> {
    return this.db.all('SELECT * FROM tasks WHERE project_id = $p ORDER BY updated_at DESC', { p: projectId }).map((r) => ({
      id: str(r.id),
      title: str(r.title),
      status: str(r.status),
      nextAction: strOrNull(r.next_action),
      requirements: JSON.parse(str(r.requirements_json)) as string[],
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    }));
  }

  checkpoints(projectId: string): Array<{ id: string; status: string; physicalSessionId: string; taskId: string | null; createdAt: string; claimedAt: string | null }> {
    return this.db.all('SELECT id, status, physical_session_id, task_id, created_at, claimed_at FROM checkpoints WHERE project_id = $p ORDER BY created_at DESC', { p: projectId }).map((r) => ({
      id: str(r.id),
      status: str(r.status),
      physicalSessionId: str(r.physical_session_id),
      taskId: strOrNull(r.task_id),
      createdAt: str(r.created_at),
      claimedAt: strOrNull(r.claimed_at),
    }));
  }

  models(): Array<{ id: string; displayName: string; tier: string; contextLimit: number | null; available: boolean; source: string; updatedAt: string }> {
    return this.db.all('SELECT * FROM model_registry ORDER BY tier, id').map((r) => ({
      id: str(r.id),
      displayName: str(r.display_name),
      tier: str(r.tier),
      contextLimit: r.context_limit === null ? null : num(r.context_limit),
      available: num(r.available) === 1,
      source: str(r.source),
      updatedAt: str(r.updated_at),
    }));
  }

  /** Daily event counts (UTC) and per-hook totals for the last `days` days. Measured from stored events. */
  eventAnalytics(projectId: string | undefined, days: number): { byDay: Array<{ day: string; events: number }>; byHook: Array<{ hook: string; events: number }>; sessions: { total: number; ended: number; observedMidSession: number } } {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const scope = projectId ? 'AND project_id = $p' : '';
    const params: Record<string, string> = projectId ? { s: since, p: projectId } : { s: since };
    const byDay = this.db
      .all(`SELECT substr(received_at, 1, 10) AS day, COUNT(*) AS n FROM events WHERE received_at >= $s AND type = 'hook' ${scope} GROUP BY day ORDER BY day`, params)
      .map((r) => ({ day: str(r.day), events: num(r.n) }));
    const byHook = this.db
      .all(`SELECT hook_event_name AS h, COUNT(*) AS n FROM events WHERE received_at >= $s AND type = 'hook' ${scope} GROUP BY h ORDER BY n DESC`, params)
      .map((r) => ({ hook: str(r.h), events: num(r.n) }));
    const s = this.db.get(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN state = 'ENDED' THEN 1 ELSE 0 END) AS ended,
              SUM(CASE WHEN start_source = 'observed_mid_session' THEN 1 ELSE 0 END) AS mid
         FROM physical_sessions WHERE started_at >= $s ${scope}`,
      params,
    ) as Row;
    return { byDay, byHook, sessions: { total: num(s.total ?? 0), ended: num(s.ended ?? 0), observedMidSession: num(s.mid ?? 0) } };
  }

  usageSummary(projectId: string | undefined): { samples: number; sources: string[] } {
    const scope = projectId ? 'WHERE project_id = $p' : '';
    const params: Record<string, string> = projectId ? { p: projectId } : {};
    const n = num(this.db.get(`SELECT COUNT(*) AS n FROM usage_samples ${scope}`, params)?.n ?? 0);
    const sources = this.db.all(`SELECT DISTINCT source FROM usage_samples ${scope}`, params).map((r) => str(r.source));
    return { samples: n, sources };
  }

  saveHealthRun(results: Array<{ id: string; status: string; message: string; fix?: string; durationMs: number }>): string {
    const runId = newId('hc');
    const t = nowIso();
    this.db.tx(() => {
      for (const r of results) {
        this.db.run(
          'INSERT INTO health_checks (id, run_id, check_id, status, message, fix, duration_ms, created_at) VALUES ($id, $run, $c, $s, $m, $f, $d, $t)',
          { id: newId('hck'), run: runId, c: r.id, s: r.status, m: r.message, f: r.fix ?? null, d: r.durationMs, t },
        );
      }
    });
    return runId;
  }

  latestHealthRun(): { runId: string; ranAt: string; results: Array<{ id: string; status: string; message: string; fix: string | null; durationMs: number }> } | null {
    const last = this.db.get('SELECT run_id, created_at FROM health_checks ORDER BY created_at DESC, rowid DESC LIMIT 1');
    if (!last) return null;
    const runId = str(last.run_id);
    const results = this.db.all('SELECT * FROM health_checks WHERE run_id = $r ORDER BY rowid', { r: runId }).map((r) => ({
      id: str(r.check_id),
      status: str(r.status),
      message: str(r.message),
      fix: strOrNull(r.fix),
      durationMs: num(r.duration_ms ?? 0),
    }));
    return { runId, ranAt: str(last.created_at), results };
  }

  /** Everything TokenMind stores for one project, for export. Raw secrets are never stored, so none are exported. */
  exportProject(projectId: string): Record<string, unknown[]> {
    const tables = ['projects', 'logical_conversations', 'physical_sessions', 'state_transitions', 'tasks', 'checkpoints', 'memory_records', 'memory_sources', 'events', 'usage_samples', 'injections', 'settings'];
    const out: Record<string, unknown[]> = {};
    for (const t of tables) {
      const col = t === 'projects' ? 'id' : 'project_id';
      out[t] = this.db.all(`SELECT * FROM ${t} WHERE ${col} = $p`, { p: projectId });
    }
    return out;
  }

  /**
   * Deterministic efficiency signals for one session, from recorded hook events (§9; no model call):
   * files read more than once, failed tool calls, and totals.
   */
  sessionEfficiency(projectId: string, sessionId: string): {
    toolCalls: number;
    failures: number;
    prompts: number;
    repeatedReads: Array<{ file: string; count: number }>;
  } {
    const counts = this.db.get(
      `SELECT
         SUM(CASE WHEN hook_event_name IN ('PostToolUse', 'PostToolUseFailure') THEN 1 ELSE 0 END) AS tools,
         SUM(CASE WHEN hook_event_name = 'PostToolUseFailure' THEN 1 ELSE 0 END) AS failures,
         SUM(CASE WHEN hook_event_name = 'UserPromptSubmit' THEN 1 ELSE 0 END) AS prompts
       FROM events WHERE project_id = $p AND session_id = $s AND type = 'hook'`,
      { p: projectId, s: sessionId },
    );
    const reads = this.db
      .all(
        // Repeated reads count only reads that got the same answer: the same file, unchanged, and the same part of it.
        // A read after the file changed has a different response hash and starts a new count. Events stored before
        // the hash was recorded have none (NULL) and group together, as they did before.
        `SELECT file, MAX(n) AS n FROM (
           SELECT json_extract(payload_json, '$.tool_input.file_path') AS file,
                  COALESCE(json_extract(payload_json, '$.tool_response_sha256'), json_extract(payload_json, '$.tool_response.sha256')) AS answer,
                  COUNT(*) AS n
           FROM events
           WHERE project_id = $p AND session_id = $s AND type = 'hook' AND hook_event_name = 'PostToolUse'
             AND json_extract(payload_json, '$.tool_name') = 'Read' AND json_extract(payload_json, '$.tool_input.file_path') IS NOT NULL
           GROUP BY file, answer
         )
         GROUP BY file HAVING n > 1 ORDER BY n DESC, file LIMIT 10`,
        { p: projectId, s: sessionId },
      )
      .map((r) => ({ file: str(r.file), count: num(r.n) }));
    return { toolCalls: num(counts?.tools ?? 0), failures: num(counts?.failures ?? 0), prompts: num(counts?.prompts ?? 0), repeatedReads: reads };
  }
}
