import { sha256 } from '@tokenmind/core';
import type { ContextSample, Store } from '@tokenmind/storage';
import type { PhysicalSession } from '@tokenmind/contracts';
import { z } from 'zod';

const n = z.number().finite().nonnegative();

/** Status line stdin (docs/capabilities.md §8). Only documented fields are read; the rest is ignored. */
export const StatusLineSnapshotSchema = z.looseObject({
  session_id: z.string().min(1).max(200),
  cwd: z.string().max(4096).optional(),
  version: z.string().max(40).optional(),
  model: z.looseObject({ id: z.string().max(200).optional(), display_name: z.string().max(200).optional() }).optional(),
  context_window: z
    .looseObject({
      context_window_size: n.optional(),
      used_percentage: n.nullable().optional(),
      current_usage: z
        .looseObject({
          input_tokens: n.optional(),
          output_tokens: n.optional(),
          cache_creation_input_tokens: n.optional(),
          cache_read_input_tokens: n.optional(),
        })
        .nullable()
        .optional(),
    })
    .optional(),
  rate_limits: z.unknown().optional(),
});
export type StatusLineSnapshot = z.infer<typeof StatusLineSnapshotSchema>;

/** Context occupancy from the last request's input side. Null when Claude Code has not reported usage yet. */
export function occupancyFrom(s: StatusLineSnapshot): number | null {
  const cw = s.context_window;
  const u = cw?.current_usage;
  if (!cw?.context_window_size || !u) return null;
  const used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  if (used === 0) return null;
  return Math.round((used / cw.context_window_size) * 1000) / 10;
}

/** Keep only the rate-limit numbers; no identifiers. */
function sanitizeRateLimits(v: unknown): unknown {
  if (!v || typeof v !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const [k, w] of Object.entries(v as Record<string, unknown>)) {
    if (!w || typeof w !== 'object') continue;
    const inner: Record<string, number | string> = {};
    for (const [ik, iv] of Object.entries(w as Record<string, unknown>)) {
      if (typeof iv === 'number' && Number.isFinite(iv)) inner[ik] = iv;
      else if (typeof iv === 'string' && iv.length <= 40 && /^[\w:.+-]+$/.test(iv)) inner[ik] = iv;
    }
    if (Object.keys(inner).length) out[k.slice(0, 40)] = inner;
  }
  return Object.keys(out).length ? out : null;
}

export interface ContextStatus {
  state: 'measured' | 'stale' | 'unknown';
  percent: number | null;
  source: 'statusline' | 'claude_code' | null;
  sampledAt: string | null;
  contextWindowSize: number | null;
  reason: string;
}

/** A sample is stale when hook events arrived well after it: the context may have grown since. */
const STALE_AFTER_EVENTS_MS = 2 * 60_000;

export function contextStatus(sample: ContextSample | null, session: Pick<PhysicalSession, 'lastEventAt'> | null): ContextStatus {
  if (!sample || sample.occupancyPercent === null) {
    return {
      state: 'unknown',
      percent: null,
      source: null,
      sampledAt: sample?.sampledAt ?? null,
      contextWindowSize: sample?.contextWindowSize ?? null,
      reason: sample ? 'Claude Code has not reported token usage for this session yet.' : 'No status line data for this session. Install the TokenMind status line (`tokenmind statusline install`).',
    };
  }
  const lastEvent = session?.lastEventAt ? Date.parse(session.lastEventAt) : 0;
  const stale = lastEvent - Date.parse(sample.sampledAt) > STALE_AFTER_EVENTS_MS;
  return {
    state: stale ? 'stale' : 'measured',
    percent: sample.occupancyPercent,
    source: sample.source === 'claude_code' ? 'claude_code' : 'statusline',
    sampledAt: sample.sampledAt,
    contextWindowSize: sample.contextWindowSize,
    reason: stale
      ? 'Activity continued after the last context update.'
      : sample.source === 'claude_code'
        ? "Reported by Claude Code's context breakdown, as its Context panel shows it."
        : 'Reported by the Claude Code status line.',
  };
}

export interface StatusLineResult {
  line: string;
  recorded: boolean;
  known: boolean;
}

function age(iso: string | null, now: number): string {
  if (!iso) return '–';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
}

/** Record a status line snapshot and render the TokenMind segment. No model call, no disk scan. */
export function handleStatusLine(store: Store, snap: StatusLineSnapshot, now = Date.now()): StatusLineResult {
  const session = store.sessions.findByProviderId('claude-code', snap.session_id);
  const occupancy = occupancyFrom(snap);
  if (!session) {
    const ctx = occupancy === null ? 'ctx unknown' : `ctx ${Math.round(occupancy)}%`;
    return { line: `TokenMind | no session yet | ${ctx} | native`, recorded: false, known: false };
  }
  const project = store.projects.get(session.projectId);
  const u = snap.context_window?.current_usage ?? null;
  const rateLimits = sanitizeRateLimits(snap.rate_limits);
  const fields = {
    model: snap.model?.id ?? null,
    inputTokens: u?.input_tokens ?? null,
    outputTokens: u?.output_tokens ?? null,
    cacheCreationTokens: u?.cache_creation_input_tokens ?? null,
    cacheReadTokens: u?.cache_read_input_tokens ?? null,
    contextWindowSize: snap.context_window?.context_window_size ?? null,
    occupancyPercent: occupancy,
    reportedPercent: snap.context_window?.used_percentage ?? null,
    rateLimits,
  };
  const recorded = store.usage.insertIfChanged({
    projectId: project.id,
    sessionId: session.id,
    source: 'statusline',
    quality: 'measured',
    claudeCodeVersion: snap.version ?? null,
    sampledAt: new Date(now).toISOString(),
    fingerprint: sha256(JSON.stringify(fields)),
    ...fields,
  });
  const settings = store.settings.resolve(project.id);
  const ctx = occupancy === null ? 'ctx unknown' : `ctx ${Math.round(occupancy)}%/${settings.handoffThreshold}%`;
  const line = [`TokenMind`, project.displayName.slice(0, 24), `#${session.sequence}`, ctx, `ev ${session.eventCount} · ${age(session.lastEventAt, now)}`, 'native'].join(' | ');
  return { line, recorded, known: true };
}

/** Context as the TokenMind panel reads it from Claude Code (`$.session.usage`), sent with no model call. */
export const PluginContextSchema = z.object({
  claudeSessionId: z.string().min(1).max(200),
  percent: z.number().min(0).max(1000),
  tokens: z.number().int().min(0).nullable(),
  window: z.number().int().min(1).nullable(),
  measuredAgainst: z.enum(['compaction', 'model']),
  claudeCodeVersion: z.string().max(40).nullable().optional(),
});
export type PluginContext = z.infer<typeof PluginContextSchema>;

export function recordPluginContext(store: Store, c: PluginContext, now = Date.now()): { recorded: boolean; projectId: string; sessionId: string } | null {
  const session = store.sessions.findByProviderId('claude-code', c.claudeSessionId);
  if (!session) return null;
  const percent = Math.round(c.percent * 10) / 10;
  const fields = { percent, tokens: c.tokens, window: c.window, measuredAgainst: c.measuredAgainst };
  const recorded = store.usage.insertIfChanged({
    projectId: session.projectId,
    sessionId: session.id,
    source: 'claude_code',
    quality: 'measured',
    claudeCodeVersion: c.claudeCodeVersion ?? null,
    sampledAt: new Date(now).toISOString(),
    fingerprint: sha256(JSON.stringify(fields)),
    model: null,
    inputTokens: c.tokens,
    outputTokens: null,
    cacheCreationTokens: null,
    cacheReadTokens: null,
    contextWindowSize: c.window,
    occupancyPercent: percent,
    reportedPercent: percent,
    rateLimits: null,
  });
  return { recorded, projectId: session.projectId, sessionId: session.id };
}
