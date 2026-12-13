import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@tokenmind/contracts';
import { resolveSettings } from '../src/index.ts';

describe('settings', () => {
  it('has the documented defaults', () => {
    expect(DEFAULT_SETTINGS.prepareThreshold).toBe(70);
    expect(DEFAULT_SETTINGS.handoffThreshold).toBe(80);
    expect(DEFAULT_SETTINGS.autoHandoff).toBe(false);
    expect(DEFAULT_SETTINGS.budgets.perPromptInjectionEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.budgets.sessionInjectionCapTokens).toBe(4000);
    expect(DEFAULT_SETTINGS.routing.strategy).toBe('manual');
  });

  it('merges global then project overrides, keeping nested defaults', () => {
    const s = resolveSettings({ handoffThreshold: 85, budgets: { startupMemoryTokens: 1000 } }, { prepareThreshold: 75 });
    expect(s).toMatchObject({ prepareThreshold: 75, handoffThreshold: 85 });
    expect(s.budgets.startupMemoryTokens).toBe(1000);
    expect(s.budgets.continuationPacketTokens).toBe(3000);
  });

  it('rejects prepare >= handoff', () => {
    expect(() => resolveSettings({ prepareThreshold: 80, handoffThreshold: 80 })).toThrow(/invalid/i);
  });

  it('rejects out-of-range values', () => {
    expect(() => resolveSettings({ handoffThreshold: 150 })).toThrow();
  });
});
