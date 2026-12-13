import { canTransition, evaluateContextPolicy, TokenMindError, type TelemetryQuality } from '@tokenmind/core';
import type { PhysicalSession, SessionState } from '@tokenmind/contracts';
import type { GitState } from '@tokenmind/memory';
import type { Store } from '@tokenmind/storage';
import { createCheckpoint } from './checkpoints.ts';
import { contextStatus } from './telemetry.ts';

/**
 * Native handoff policy (master prompt §5, ADR 0004), run at a safe boundary: the end of a turn
 * (Stop), or a context update while the session is idle after one. No model call.
 *
 * - At the prepare threshold: save a checkpoint (ACTIVE → PREPARING → CHECKPOINT_READY).
 * - At the handoff threshold, once the rotation gates allow it: refresh the checkpoint and ask the
 *   person to run /clear (→ WAITING_SAFE_BOUNDARY). TokenMind never claims a switch happened.
 * - After context falls back below the prepare threshold minus hysteresis (compaction): CANCEL.
 */

export interface HandoffOutcome {
  action: 'none' | 'prepared' | 'suggested' | 'refreshed' | 'cancelled' | 'blocked';
  reason: string;
  percent: number | null;
  checkpointId: string | null;
  /** User-only text for the Stop hook, set once when the /clear suggestion is first made. */
  message: string | null;
}

const CANCELLED_BY_PERSON = 'cancelled by the person';

/** A checkpoint older than this is rebuilt at the next safe boundary while a handoff is pending. */
const REFRESH_AFTER_MS = 2 * 60_000;

export async function evaluateHandoff(
  store: Store,
  projectId: string,
  sessionId: string,
  opts: { now?: Date; git?: (root: string) => Promise<GitState | null> } = {},
): Promise<HandoffOutcome> {
  const now = opts.now ?? new Date();
  const settings = store.settings.resolve(projectId);
  let session = store.sessions.get(projectId, sessionId);
  const ctx = contextStatus(store.usage.latestForSession(projectId, sessionId), session);
  const quality: TelemetryQuality = ctx.state === 'measured' ? 'measured' : ctx.state === 'stale' ? 'estimated' : 'unknown';
  const pct = ctx.percent;
  const out = (action: HandoffOutcome['action'], reason: string, checkpointId: string | null = null, message: string | null = null): HandoffOutcome => ({
    action, reason, percent: pct, checkpointId, message,
  });
  if (pct === null || quality === 'unknown') return out('none', 'telemetry_unknown');

  // Context fell back (compaction, or a large tool result left the window): stand down.
  const fell = pct < settings.prepareThreshold - settings.hysteresisPercent;
  if ((session.state === 'CHECKPOINT_READY' || session.state === 'WAITING_SAFE_BOUNDARY') && fell) {
    store.sessions.applyTransition(projectId, sessionId, 'CANCEL', `${sessionId}:cancel:${now.toISOString()}`, `context fell to ${pct}%`);
    return out('cancelled', 'below_prepare_minus_hysteresis');
  }

  // A handoff the person cancelled stays off until context falls back below the prepare threshold.
  const last = store.sessions.transitions(projectId, sessionId).at(-1);
  const cancelledAt = last?.event === 'CANCEL' && last.reason === CANCELLED_BY_PERSON ? last.createdAt : null;
  const armed = cancelledAt === null || store.usage.history(projectId, sessionId).some((h) => h.at > cancelledAt && h.percent !== null && h.percent < settings.prepareThreshold - settings.hysteresisPercent);
  const claimed = store.checkpoints.list(projectId, 200).filter((c) => c.logicalConversationId === session.logicalConversationId && c.status === 'claimed');
  const lastRotation = claimed.map((c) => c.claimedAt).filter((t): t is string => t !== null).sort().at(-1) ?? null;
  const prompts = store.queries.sessionEfficiency(projectId, sessionId).prompts;
  const policy = () =>
    evaluateContextPolicy({
      occupancyPercent: pct,
      quality,
      state: session.state,
      settings,
      armed,
      lastRotationAt: lastRotation ? new Date(lastRotation) : null,
      promptsSinceRotation: prompts,
      rotationsForTask: claimed.length,
      now,
    });

  let decision = policy();
  let prepared: string | null = null;
  if (decision.action === 'prepare') {
    const key = `${sessionId}:prepare:${now.toISOString()}`;
    store.sessions.applyTransition(projectId, sessionId, 'PREPARE', key, decision.reason);
    try {
      const { stored } = await createCheckpoint(store, projectId, sessionId, { git: opts.git, now });
      store.sessions.applyTransition(projectId, sessionId, 'CHECKPOINT_SAVED', `${stored.id}:saved`, `checkpoint ${stored.id}`);
      prepared = stored.id;
    } catch (err) {
      store.sessions.applyTransition(projectId, sessionId, 'CHECKPOINT_FAILED', `${key}:failed`, err instanceof Error ? err.message.slice(0, 200) : 'failed');
      return out('blocked', 'checkpoint_failed');
    }
    session = store.sessions.get(projectId, sessionId);
    decision = policy();
    if (decision.action === 'none') return out('prepared', 'prepare_threshold', prepared);
  }

  if (decision.action === 'blocked') return out(prepared ? 'prepared' : 'blocked', decision.reason, prepared);

  if (decision.action === 'suggest_handoff' || decision.action === 'request_handoff') {
    let checkpointId = prepared;
    if (!checkpointId) {
      const pending = store.checkpoints.latestPending(projectId, { sessionId });
      if (!pending || now.getTime() - Date.parse(pending.createdAt) > REFRESH_AFTER_MS) {
        checkpointId = (await createCheckpoint(store, projectId, sessionId, { git: opts.git, now })).stored.id;
      } else checkpointId = pending.id;
    }
    store.sessions.applyTransition(projectId, sessionId, 'REQUEST_HANDOFF', `${checkpointId}:request`, decision.reason);
    return out('suggested', decision.reason, checkpointId, handoffMessage(pct, settings.handoffThreshold, settings.autoCompact));
  }

  // Waiting for the person's /clear: keep the checkpoint current at each safe boundary.
  if (session.state === 'WAITING_SAFE_BOUNDARY') {
    const pending = store.checkpoints.latestPending(projectId, { sessionId });
    if (!pending || now.getTime() - Date.parse(pending.createdAt) > REFRESH_AFTER_MS) {
      const { stored } = await createCheckpoint(store, projectId, sessionId, { git: opts.git, now });
      return out('refreshed', 'checkpoint_refreshed', stored.id);
    }
    return out('none', 'waiting_for_clear', pending.id);
  }
  return out(prepared ? 'prepared' : 'none', prepared ? 'prepare_threshold' : decision.reason, prepared);
}

export function handoffMessage(percent: number, threshold: number, autoCompact = false): string {
  if (autoCompact) {
    return `TokenMind: context at ${Math.round(percent)}% (auto compact at ${threshold}%). A checkpoint of this task is saved. TokenMind compacts the conversation when this turn ends and gives the session its task back. Nothing to do.`;
  }
  return `TokenMind: context at ${Math.round(percent)}% (handoff at ${threshold}%). A checkpoint of this task is saved. Nothing to do: when Claude Code compacts, TokenMind gives the session its task back. For a fully fresh context instead, run /clear.`;
}

/** How long after a `/clear` the new session may pick up the old one's checkpoint (ADR 0004). */
export const HANDOFF_WINDOW_MS = 30 * 60_000;

/**
 * SessionEnd. For `reason: clear` with a checkpoint to hand over, the session is not simply ended: it moves
 * to STARTING_SUCCESSOR (the /clear is the safe boundary the person chose), so the SessionStart `clear` that
 * follows can continue it. Otherwise it ends as before. Runs inside the ingest transaction.
 */
export function closeSession(store: Store, projectId: string, session: PhysicalSession, reason: string | null, eventId: string, at: string): 'handoff' | 'ended' | 'closed' {
  const live = store.sessions.get(projectId, session.id);
  if (live.state === 'ENDED' || live.state === 'ARCHIVED_PREDECESSOR') return 'closed';
  if (reason === 'clear') {
    const pending = store.checkpoints.latestPending(projectId, { sessionId: live.id, since: new Date(Date.parse(at) - HANDOFF_WINDOW_MS).toISOString() });
    // Only a session whose handoff was prepared (by the policy or the person) hands over; a cancelled one ends.
    const path: Partial<Record<SessionState, Array<'CHECKPOINT_SAVED' | 'REQUEST_HANDOFF' | 'SAFE_BOUNDARY_REACHED'>>> = {
      PREPARING: ['CHECKPOINT_SAVED', 'REQUEST_HANDOFF', 'SAFE_BOUNDARY_REACHED'],
      CHECKPOINT_READY: ['REQUEST_HANDOFF', 'SAFE_BOUNDARY_REACHED'],
      WAITING_SAFE_BOUNDARY: ['SAFE_BOUNDARY_REACHED'],
    };
    const steps = path[live.state];
    if (pending && steps) {
      for (const ev of steps) store.sessions.applyTransition(projectId, live.id, ev, `${eventId}:${ev}`, `/clear with checkpoint ${pending.id}`);
      store.sessions.markClosed(projectId, live.id, reason, at);
      return 'handoff';
    }
  }
  if (canTransition(live.state, 'END')) {
    store.sessions.markEnded(projectId, live.id, reason, `end:${eventId}`);
    return 'ended';
  }
  store.sessions.markClosed(projectId, live.id, reason, at);
  return 'closed';
}

/**
 * The person asks for a handoff now (panel, CLI, dashboard): save a fresh checkpoint and wait for /clear,
 * whatever the context figure says.
 */
export async function requestHandoff(
  store: Store,
  projectId: string,
  sessionId: string,
  opts: { now?: Date; git?: (root: string) => Promise<GitState | null> } = {},
): Promise<{ checkpointId: string; state: SessionState; message: string }> {
  const now = opts.now ?? new Date();
  const s = store.sessions.get(projectId, sessionId);
  const key = `${sessionId}:manual:${now.toISOString()}`;
  if (s.state === 'ACTIVE') store.sessions.applyTransition(projectId, sessionId, 'PREPARE', `${key}:prepare`, 'requested by the person');
  else if (s.state !== 'PREPARING' && s.state !== 'CHECKPOINT_READY' && s.state !== 'WAITING_SAFE_BOUNDARY') {
    throw new TokenMindError('invalid_transition', `A handoff cannot start while the session is ${s.state}.`, 409);
  }
  let stored;
  try {
    stored = (await createCheckpoint(store, projectId, sessionId, { git: opts.git, now })).stored;
  } catch (err) {
    if (store.sessions.get(projectId, sessionId).state === 'PREPARING') store.sessions.applyTransition(projectId, sessionId, 'CHECKPOINT_FAILED', `${key}:failed`, 'checkpoint failed');
    throw err;
  }
  if (store.sessions.get(projectId, sessionId).state === 'PREPARING') store.sessions.applyTransition(projectId, sessionId, 'CHECKPOINT_SAVED', `${stored.id}:saved`, `checkpoint ${stored.id}`);
  if (store.sessions.get(projectId, sessionId).state === 'CHECKPOINT_READY') store.sessions.applyTransition(projectId, sessionId, 'REQUEST_HANDOFF', `${stored.id}:request`, 'requested by the person');
  return {
    checkpointId: stored.id,
    state: store.sessions.get(projectId, sessionId).state,
    message: 'TokenMind: checkpoint saved. Run /clear in this session to continue the task in a fresh context. Nothing has switched yet.',
  };
}

/** The person cancels a pending handoff: back to ACTIVE, its checkpoint superseded, and no new prompt until context falls. */
export function cancelHandoff(store: Store, projectId: string, sessionId: string, now = new Date()): { state: SessionState; cancelled: boolean } {
  const s = store.sessions.get(projectId, sessionId);
  if (s.state !== 'PREPARING' && s.state !== 'CHECKPOINT_READY' && s.state !== 'WAITING_SAFE_BOUNDARY') return { state: s.state, cancelled: false };
  store.sessions.applyTransition(projectId, sessionId, 'CANCEL', `${sessionId}:cancel:${now.toISOString()}`, CANCELLED_BY_PERSON);
  store.checkpoints.supersedePending(projectId, sessionId);
  return { state: store.sessions.get(projectId, sessionId).state, cancelled: true };
}
