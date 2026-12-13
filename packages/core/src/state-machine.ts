import type { SessionState } from '@tokenmind/contracts';
import { TokenMindError } from './errors.ts';

/**
 * Handoff lifecycle of a physical session (master prompt §5).
 * The predecessor moves ACTIVE → … → ARCHIVED_PREDECESSOR; a successor starts in
 * ACTIVE_SUCCESSOR and becomes ACTIVE once continuation is confirmed.
 */
export const SESSION_EVENTS = [
  'PREPARE',
  'CHECKPOINT_SAVED',
  'CHECKPOINT_FAILED',
  'REQUEST_HANDOFF',
  'CANCEL',
  'SAFE_BOUNDARY_REACHED',
  'SUCCESSOR_STARTED',
  'SUCCESSOR_FAILED',
  'RESTORE_CONFIRMED',
  'CONTINUATION_CONFIRMED',
  'RETRY',
  'MANUAL_CONTINUE',
  'PAUSE',
  'RESUME',
  'FAIL',
  'RECOVER',
  'END',
] as const;
export type SessionEvent = (typeof SESSION_EVENTS)[number];

const TERMINAL: ReadonlySet<SessionState> = new Set(['ARCHIVED_PREDECESSOR', 'ENDED']);
const ANY_LIVE: ReadonlySet<SessionState> = new Set([
  'ACTIVE',
  'PREPARING',
  'CHECKPOINT_READY',
  'WAITING_SAFE_BOUNDARY',
  'STARTING_SUCCESSOR',
  'RESTORING',
  'ACTIVE_SUCCESSOR',
  'PAUSED',
  'RECOVERY_REQUIRED',
]);

type Table = Partial<Record<SessionEvent, Partial<Record<SessionState, SessionState>>>>;

const TABLE: Table = {
  PREPARE: { ACTIVE: 'PREPARING' },
  CHECKPOINT_SAVED: { PREPARING: 'CHECKPOINT_READY' },
  // A failed checkpoint never disturbs the running session.
  CHECKPOINT_FAILED: { PREPARING: 'ACTIVE' },
  REQUEST_HANDOFF: { CHECKPOINT_READY: 'WAITING_SAFE_BOUNDARY' },
  CANCEL: { PREPARING: 'ACTIVE', CHECKPOINT_READY: 'ACTIVE', WAITING_SAFE_BOUNDARY: 'ACTIVE' },
  SAFE_BOUNDARY_REACHED: { WAITING_SAFE_BOUNDARY: 'STARTING_SUCCESSOR' },
  SUCCESSOR_STARTED: { STARTING_SUCCESSOR: 'RESTORING' },
  SUCCESSOR_FAILED: { STARTING_SUCCESSOR: 'RECOVERY_REQUIRED', RESTORING: 'RECOVERY_REQUIRED' },
  RESTORE_CONFIRMED: { RESTORING: 'ARCHIVED_PREDECESSOR' },
  CONTINUATION_CONFIRMED: { ACTIVE_SUCCESSOR: 'ACTIVE' },
  RETRY: { RECOVERY_REQUIRED: 'STARTING_SUCCESSOR' },
  MANUAL_CONTINUE: { RECOVERY_REQUIRED: 'ACTIVE' },
  RESUME: { PAUSED: 'ACTIVE' },
  RECOVER: { FAILED: 'RECOVERY_REQUIRED' },
};

export function nextState(from: SessionState, event: SessionEvent): SessionState {
  if (TERMINAL.has(from)) {
    throw new TokenMindError('invalid_transition', `Session is ${from}; ${event} is not allowed`, 409);
  }
  if (event === 'PAUSE') {
    if (from === 'PAUSED' || from === 'FAILED') throw invalid(from, event);
    return 'PAUSED';
  }
  if (event === 'FAIL') {
    if (from === 'FAILED') throw invalid(from, event);
    return 'FAILED';
  }
  if (event === 'END') {
    if (!ANY_LIVE.has(from) && from !== 'FAILED') throw invalid(from, event);
    return 'ENDED';
  }
  const to = TABLE[event]?.[from];
  if (!to) throw invalid(from, event);
  return to;
}

export function canTransition(from: SessionState, event: SessionEvent): boolean {
  try {
    nextState(from, event);
    return true;
  } catch {
    return false;
  }
}

function invalid(from: SessionState, event: SessionEvent): TokenMindError {
  return new TokenMindError('invalid_transition', `${event} is not allowed from ${from}`, 409);
}
