import { z } from 'zod';

/** Physical session / handoff states from master prompt §5. */
export const SESSION_STATES = [
  'ACTIVE',
  'PREPARING',
  'CHECKPOINT_READY',
  'WAITING_SAFE_BOUNDARY',
  'STARTING_SUCCESSOR',
  'RESTORING',
  'ACTIVE_SUCCESSOR',
  'ARCHIVED_PREDECESSOR',
  'PAUSED',
  'FAILED',
  'RECOVERY_REQUIRED',
  'ENDED',
] as const;
export const SessionStateSchema = z.enum(SESSION_STATES);
export type SessionState = z.infer<typeof SessionStateSchema>;

export const MODES = ['native', 'managed'] as const;
export const ModeSchema = z.enum(MODES);
export type Mode = z.infer<typeof ModeSchema>;
