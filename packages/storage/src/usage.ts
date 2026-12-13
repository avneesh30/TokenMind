import { newId } from '@tokenmind/core';
import { num, str, strOrNull, type Db, type Row } from './db.ts';

export interface ContextSample {
  id: string;
  projectId: string;
  sessionId: string | null;
  /** `claude_code`: the context breakdown Claude Code gives a plugin (its own count, the figure its Context panel shows). */
  source: 'statusline' | 'otel' | 'transcript' | 'cli_json' | 'claude_code';
  quality: 'measured' | 'derived' | 'estimated';
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheCreationTokens: number | null;
  cacheReadTokens: number | null;
  contextWindowSize: number | null;
  /** Computed by TokenMind from current_usage / context_window_size, so its meaning never changes. */
  occupancyPercent: number | null;
  /** Claude Code's own used_percentage, stored as reported (its meaning changed in 2.1.336). */
  reportedPercent: number | null;
  rateLimits: unknown;
  claudeCodeVersion: string | null;
  sampledAt: string;
}

const numOrNull = (v: unknown) => (v === null || v === undefined ? null : num(v));

function toSample(r: Row): ContextSample {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    sessionId: strOrNull(r.session_id),
    source: str(r.source) as ContextSample['source'],
    quality: str(r.quality) as ContextSample['quality'],
    model: strOrNull(r.model),
    inputTokens: numOrNull(r.input_tokens),
    outputTokens: numOrNull(r.output_tokens),
    cacheCreationTokens: numOrNull(r.cache_creation_tokens),
    cacheReadTokens: numOrNull(r.cache_read_tokens),
    contextWindowSize: numOrNull(r.context_window_size),
    occupancyPercent: numOrNull(r.occupancy_percent),
    reportedPercent: numOrNull(r.reported_percent),
    rateLimits: r.rate_limits_json ? JSON.parse(str(r.rate_limits_json)) : null,
    claudeCodeVersion: strOrNull(r.claude_code_version),
    sampledAt: str(r.sampled_at),
  };
}

export type NewContextSample = Omit<ContextSample, 'id'> & { fingerprint: string };

/** Context and token samples. Every query is scoped by project. */
export class UsageRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Store a sample unless it repeats the session's previous one (the status line refreshes often
   * with unchanged numbers). Returns whether a row was written.
   */
  insertIfChanged(s: NewContextSample): boolean {
    const last = this.db.get('SELECT fingerprint FROM usage_samples WHERE project_id = $p AND session_id IS $s AND source = $src ORDER BY sampled_at DESC, rowid DESC LIMIT 1', {
      p: s.projectId,
      s: s.sessionId,
      src: s.source,
    });
    if (last && last.fingerprint === s.fingerprint) return false;
    this.db.run(
      `INSERT INTO usage_samples (id, project_id, session_id, source, quality, model, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens,
         context_window_size, occupancy_percent, reported_percent, rate_limits_json, claude_code_version, fingerprint, sampled_at)
       VALUES ($id, $p, $s, $src, $q, $m, $in, $out, $cc, $cr, $cw, $occ, $rep, $rl, $v, $fp, $at)`,
      {
        id: newId('use'),
        p: s.projectId,
        s: s.sessionId,
        src: s.source,
        q: s.quality,
        m: s.model,
        in: s.inputTokens,
        out: s.outputTokens,
        cc: s.cacheCreationTokens,
        cr: s.cacheReadTokens,
        cw: s.contextWindowSize,
        occ: s.occupancyPercent,
        rep: s.reportedPercent,
        rl: s.rateLimits === null || s.rateLimits === undefined ? null : JSON.stringify(s.rateLimits),
        v: s.claudeCodeVersion,
        fp: s.fingerprint,
        at: s.sampledAt,
      },
    );
    return true;
  }

  latestForSession(projectId: string, sessionId: string): ContextSample | null {
    const r = this.db.get('SELECT * FROM usage_samples WHERE project_id = $p AND session_id = $s ORDER BY sampled_at DESC, rowid DESC LIMIT 1', { p: projectId, s: sessionId });
    return r ? toSample(r) : null;
  }

  latestForProject(projectId: string): ContextSample | null {
    const r = this.db.get('SELECT * FROM usage_samples WHERE project_id = $p ORDER BY sampled_at DESC, rowid DESC LIMIT 1', { p: projectId });
    return r ? toSample(r) : null;
  }

  /** Occupancy over time for one session, oldest first. */
  history(projectId: string, sessionId: string, limit = 500): Array<{ at: string; percent: number | null }> {
    return this.db
      .all('SELECT sampled_at, occupancy_percent FROM usage_samples WHERE project_id = $p AND session_id = $s ORDER BY sampled_at DESC LIMIT $l', { p: projectId, s: sessionId, l: limit })
      .map((r) => ({ at: str(r.sampled_at), percent: numOrNull(r.occupancy_percent) }))
      .reverse();
  }
}
