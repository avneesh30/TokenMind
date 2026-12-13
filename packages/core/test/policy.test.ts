import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@tokenmind/contracts';
import { evaluateContextPolicy, resolveSettings, type PolicyInput } from '../src/index.ts';

const base = (over: Partial<PolicyInput> = {}): PolicyInput => ({
  occupancyPercent: 50,
  quality: 'measured',
  state: 'ACTIVE',
  settings: DEFAULT_SETTINGS,
  armed: true,
  lastRotationAt: null,
  promptsSinceRotation: 10,
  rotationsForTask: 0,
  now: new Date('2026-12-13T10:00:00Z'),
  ...over,
});

describe('context policy', () => {
  it('never acts on unknown telemetry', () => {
    expect(evaluateContextPolicy(base({ quality: 'unknown', occupancyPercent: 95 })).action).toBe('none');
    expect(evaluateContextPolicy(base({ occupancyPercent: null })).reason).toBe('telemetry_unknown');
  });

  it('prepares at 70% and disarms', () => {
    const d = evaluateContextPolicy(base({ occupancyPercent: 71 }));
    expect(d).toMatchObject({ action: 'prepare', reason: 'prepare_threshold', armed: false });
  });

  it('does not prepare again until occupancy drops below prepare minus hysteresis', () => {
    expect(evaluateContextPolicy(base({ occupancyPercent: 72, armed: false })).reason).toBe('hysteresis');
    const dropped = evaluateContextPolicy(base({ occupancyPercent: 60, armed: false }));
    expect(dropped.armed).toBe(true);
  });

  it('prepares first when the handoff threshold is crossed without a checkpoint', () => {
    expect(evaluateContextPolicy(base({ occupancyPercent: 85 })).reason).toBe('handoff_threshold_without_checkpoint');
  });

  it('only suggests handoff when auto handoff is off (the default)', () => {
    const d = evaluateContextPolicy(base({ state: 'CHECKPOINT_READY', occupancyPercent: 82 }));
    expect(d).toMatchObject({ action: 'suggest_handoff', reason: 'auto_handoff_disabled' });
  });

  it('requests handoff when enabled and measured', () => {
    const settings = resolveSettings({ autoHandoff: true });
    expect(evaluateContextPolicy(base({ settings, state: 'CHECKPOINT_READY', occupancyPercent: 82 })).action).toBe('request_handoff');
  });

  it('never requests an automatic handoff from an estimate', () => {
    const settings = resolveSettings({ autoHandoff: true });
    const d = evaluateContextPolicy(base({ settings, quality: 'estimated', state: 'CHECKPOINT_READY', occupancyPercent: 90 }));
    expect(d).toMatchObject({ action: 'suggest_handoff', reason: 'estimated_telemetry' });
  });

  it('blocks rotation during cooldown, before minimum work, and at the rotation limit', () => {
    const settings = resolveSettings({ autoHandoff: true });
    const common = { settings, state: 'CHECKPOINT_READY' as const, occupancyPercent: 85 };
    expect(evaluateContextPolicy(base({ ...common, lastRotationAt: new Date('2026-12-13T09:55:00Z') })).reason).toBe('cooldown');
    expect(
      evaluateContextPolicy(base({ ...common, lastRotationAt: new Date('2026-12-13T09:00:00Z'), promptsSinceRotation: 1 })).reason,
    ).toBe('min_work_not_reached');
    expect(evaluateContextPolicy(base({ ...common, rotationsForTask: 3 })).reason).toBe('rotation_limit');
  });
});
