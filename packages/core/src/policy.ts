import type { SessionState, Settings } from '@tokenmind/contracts';

export type TelemetryQuality = 'measured' | 'estimated' | 'unknown';

export interface PolicyInput {
  occupancyPercent: number | null;
  quality: TelemetryQuality;
  state: SessionState;
  settings: Settings;
  /** False after a prepare fired, until occupancy falls below prepare − hysteresis. */
  armed: boolean;
  lastRotationAt: Date | null;
  promptsSinceRotation: number;
  rotationsForTask: number;
  now: Date;
}

export type PolicyAction = 'none' | 'prepare' | 'request_handoff' | 'suggest_handoff' | 'blocked';

export interface PolicyDecision {
  action: PolicyAction;
  reason: string;
  /** Value of `armed` the caller should store after this evaluation. */
  armed: boolean;
}

/**
 * Deterministic context policy (master prompt §5). Never acts on unknown telemetry,
 * and never requests an automatic handoff from an estimate.
 */
export function evaluateContextPolicy(input: PolicyInput): PolicyDecision {
  const { settings: s, occupancyPercent: pct } = input;

  if (input.quality === 'unknown' || pct === null || Number.isNaN(pct)) {
    return { action: 'none', reason: 'telemetry_unknown', armed: input.armed };
  }

  // Re-arm once occupancy has clearly dropped (e.g. after compaction or a fresh session).
  let armed = input.armed;
  if (!armed && pct < s.prepareThreshold - s.hysteresisPercent) armed = true;

  if (pct < s.prepareThreshold) return { action: 'none', reason: 'below_prepare_threshold', armed };

  const gate = rotationGate(input);

  if (input.state === 'ACTIVE') {
    if (!armed) return { action: 'none', reason: 'hysteresis', armed };
    return { action: 'prepare', reason: pct >= s.handoffThreshold ? 'handoff_threshold_without_checkpoint' : 'prepare_threshold', armed: false };
  }

  if (input.state === 'CHECKPOINT_READY' && pct >= s.handoffThreshold) {
    if (gate) return { action: 'blocked', reason: gate, armed };
    if (!s.autoHandoff || input.quality === 'estimated') {
      return { action: 'suggest_handoff', reason: s.autoHandoff ? 'estimated_telemetry' : 'auto_handoff_disabled', armed };
    }
    return { action: 'request_handoff', reason: 'handoff_threshold', armed };
  }

  return { action: 'none', reason: `state_${input.state.toLowerCase()}`, armed };
}

function rotationGate(input: PolicyInput): string | null {
  const s = input.settings;
  if (input.rotationsForTask >= s.maxRotationsPerTask) return 'rotation_limit';
  if (input.lastRotationAt) {
    const elapsedMin = (input.now.getTime() - input.lastRotationAt.getTime()) / 60_000;
    if (elapsedMin < s.cooldownMinutes) return 'cooldown';
    if (input.promptsSinceRotation < s.minPromptsBetweenRotations) return 'min_work_not_reached';
  }
  return null;
}
