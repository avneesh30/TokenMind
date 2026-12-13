import { evaluateContextPolicy, type TelemetryQuality } from '@tokenmind/core';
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
  if ((session.state === 'CHECKPOINT_READY' || session.state === 'WAITING_SAFE_BOUNDARY') && pct < settings.prepareThreshold - settings.hysteresisPercent) {
    store.sessions.applyTransition(projectId, sessionId, 'CANCEL', `${sessionId}:cancel:${now.toISOString()}`, `context fell to ${pct}%`);
    return out('cancelled', 'below_prepare_minus_hysteresis');
  }

  const claimed = store.checkpoints.list(projectId, 200).filter((c) => c.logicalConversationId === session.logicalConversationId && c.status === 'claimed');
  const lastRotation = claimed.map((c) => c.claimedAt).filter((t): t is string => t !== null).sort().at(-1) ?? null;
  const prompts = store.queries.sessionEfficiency(projectId, sessionId).prompts;
  const policy = () =>
    evaluateContextPolicy({
      occupancyPercent: pct,
      quality,
      state: session.state,
      settings,
      armed: true,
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
    return out('suggested', decision.reason, checkpointId, handoffMessage(pct, settings.handoffThreshold));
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

export function handoffMessage(percent: number, threshold: number): string {
  return `TokenMind: context at ${Math.round(percent)}% (handoff at ${threshold}%). A checkpoint of this task is saved. Run /clear to continue in a fresh context: TokenMind gives the new session the task, pending steps and changed files. Nothing has switched yet.`;
}
