/** Data shapes of the TokenMind in-Claude-Code UI, and the values it keeps in $.state. */

/** What the daemon's GET /api/v1/ui/session answers. */
export type UiSession = {
  project: { id: string; displayName: string };
  session: {
    id: string;
    sequence: number;
    state: string;
    startSource: string | null;
    eventCount: number;
    lastEventAt: string | null;
    matchedBy: 'session_id' | 'latest_active';
  } | null;
  memory: { total: number; pinned: number; injectedTokens: number; injectedRecords?: number; injectedKinds?: string[] };
  /** `autoCompact` is absent from services older than 0.2.3, `shield` from those older than 0.3.0, `toolOutput` from those older than 0.3.4. */
  settings: {
    prepareThreshold: number
    handoffThreshold: number
    autoHandoff: boolean
    autoCompact?: boolean
    shield?: {
      enabled: boolean
      categories: { secret: boolean; pii: boolean; pfi: boolean; phi: boolean }
      onError: 'block' | 'allow'
      /** Absent from services older than 0.3.1: read as on. */
      pastedRules?: boolean
      customPatterns: Array<{ name: string; pattern: string }>
    }
    toolOutput?: { enabled: boolean; thresholdChars: number; headChars: number; tailChars: number }
  };
  efficiency: { toolCalls: number; failures: number; prompts: number; repeatedReads: Array<{ file: string; count: number }> } | null;
  /** The session's handoff state (older services do not send it). */
  handoff?: {
    state: string;
    checkpoint: { id: string; createdAt: string } | null;
    /** True once TokenMind has asked the person to run /clear. */
    suggested: boolean;
    restoredFrom: { id: string; createdAt: string } | null;
    /** How often TokenMind gave this session its task back after a compaction (older services leave it out). */
    compactionRestores?: number;
  } | null;
};

/** One `tokenmind doctor` result row. */
export type CheckRow = { id: string; title: string; status: 'pass' | 'warn' | 'fail' | 'skip'; message: string; fix?: string };

export type Snapshot = {
  /** ok: daemon answered; down: not running or unreachable; no_project: folder not attached yet; error: anything else. */
  daemon: 'ok' | 'down' | 'no_project' | 'error' | 'unknown';
  checkedAt: number;
  detail: string;
  data: UiSession | null;
};

/** One used row of Claude Code's own context breakdown (as its Context panel and /context list it). */
export type ContextPart = { id: string; name: string; tokens: number; color: string };

/**
 * Context as Claude Code itself reports it to the mod (`$.session.usage()`).
 * `window` is what the percentage is measured against: Claude Code's compaction window when it gives a
 * breakdown (`compaction`, the figure its own Context panel shows), otherwise the model's window (`model`).
 */
export type ContextReading = {
  percent: number | null;
  tokens: number | null;
  window: number | null;
  costUsd: number | null;
  at: number;
  measuredAgainst: 'compaction' | 'model' | null;
  parts: ContextPart[];
};

export type DoctorSummary = { ranAt: string; pass: number; warn: number; fail: number; skip: number; rows: CheckRow[] };

declare module 'claude-code' {
  interface PluginState {
    'tokenmind': {
      snapshot: Shaped<Snapshot>
      context: Shaped<ContextReading>
      doctor: Shaped<DoctorSummary | null>
      bandHidden: boolean
      warnedKey: string
      greeted: boolean
      widgetOpened: boolean
      compactGate: { armed: boolean; retryAt: number }
      /** How many values Secret Shield hid in this session, by category (counts only, never a value). */
      shieldHidden: { secret: number; pii: number; pfi: number; phi: number }
      /** The main conversation's last request, for the cold-cache hint: time, cache lifetime, tokens re-sent. */
      cache: { at: number; ttlMs: number; tokens: number } | null
      /** True while the cache has expired with a large context (redraws the band). */
      cacheCold: boolean
    }
  }
}
