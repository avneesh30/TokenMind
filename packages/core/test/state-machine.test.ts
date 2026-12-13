import { describe, expect, it } from 'vitest';
import { canTransition, nextState } from '../src/index.ts';

describe('session state machine', () => {
  it('walks the full predecessor handoff path', () => {
    let s = nextState('ACTIVE', 'PREPARE');
    expect(s).toBe('PREPARING');
    s = nextState(s, 'CHECKPOINT_SAVED');
    s = nextState(s, 'REQUEST_HANDOFF');
    expect(s).toBe('WAITING_SAFE_BOUNDARY');
    s = nextState(s, 'SAFE_BOUNDARY_REACHED');
    s = nextState(s, 'SUCCESSOR_STARTED');
    expect(s).toBe('RESTORING');
    expect(nextState(s, 'RESTORE_CONFIRMED')).toBe('ARCHIVED_PREDECESSOR');
  });

  it('keeps the session active when the checkpoint fails', () => {
    expect(nextState('PREPARING', 'CHECKPOINT_FAILED')).toBe('ACTIVE');
  });

  it('goes to recovery when the successor fails, and supports retry or manual continue', () => {
    expect(nextState('STARTING_SUCCESSOR', 'SUCCESSOR_FAILED')).toBe('RECOVERY_REQUIRED');
    expect(nextState('RESTORING', 'SUCCESSOR_FAILED')).toBe('RECOVERY_REQUIRED');
    expect(nextState('RECOVERY_REQUIRED', 'RETRY')).toBe('STARTING_SUCCESSOR');
    expect(nextState('RECOVERY_REQUIRED', 'MANUAL_CONTINUE')).toBe('ACTIVE');
  });

  it('confirms a successor only once continuation is confirmed', () => {
    expect(nextState('ACTIVE_SUCCESSOR', 'CONTINUATION_CONFIRMED')).toBe('ACTIVE');
    expect(canTransition('ACTIVE_SUCCESSOR', 'PREPARE')).toBe(false);
  });

  it('pauses and resumes from live states', () => {
    expect(nextState('WAITING_SAFE_BOUNDARY', 'PAUSE')).toBe('PAUSED');
    expect(nextState('PAUSED', 'RESUME')).toBe('ACTIVE');
    expect(canTransition('PAUSED', 'PAUSE')).toBe(false);
  });

  it('rejects transitions out of terminal states', () => {
    expect(() => nextState('ARCHIVED_PREDECESSOR', 'PREPARE')).toThrow(/not allowed/);
    expect(() => nextState('ENDED', 'END')).toThrow(/not allowed/);
  });

  it('rejects skipping the checkpoint', () => {
    expect(canTransition('ACTIVE', 'REQUEST_HANDOFF')).toBe(false);
    expect(canTransition('PREPARING', 'SAFE_BOUNDARY_REACHED')).toBe(false);
  });
});
