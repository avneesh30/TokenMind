import { describe, expect, it } from 'vitest';
import { analyzeTranscript } from '../../packages/metrics/src/ledger.ts';
import { cacheAfter, cacheCold, coldLine, COLD_MIN_TOKENS } from '../../plugins/claude-code/hooks/model.ts';

describe('the prompt cache after a break', () => {
  it('takes the lifetime a write names, keeps it on a read, and knows nothing without one', () => {
    const one = cacheAfter(1000, { input_tokens: 1, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 500, output_tokens: 99, ephemeral_1h_input_tokens: 500 }, null);
    expect(one).toEqual({ at: 1000, ttlMs: 3_600_000, tokens: 100_600 });
    expect(cacheAfter(2000, { input_tokens: 1, cache_read_input_tokens: 100_600, cache_creation_input_tokens: 0, output_tokens: 10 }, one)).toEqual({ at: 2000, ttlMs: 3_600_000, tokens: 100_611 });
    expect(cacheAfter(3000, { cache_creation_input_tokens: 10, ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 5 }, one)!.ttlMs).toBe(300_000);
    expect(cacheAfter(4000, { input_tokens: 10 }, null)).toBeNull();
    expect(cacheAfter(5000, null, one)).toBe(one);
  });

  it('is cold only past the lifetime and with a context worth mentioning', () => {
    const c = { at: 0, ttlMs: 300_000, tokens: COLD_MIN_TOKENS };
    expect(cacheCold(c, 300_000)).toBe(false);
    expect(cacheCold(c, 300_001)).toBe(true);
    expect(cacheCold({ ...c, tokens: COLD_MIN_TOKENS - 1 }, 999_999)).toBe(false);
    expect(cacheCold(null, 999_999)).toBe(false);
  });

  it('says how long it sat, what the next message re-writes, and what to run', () => {
    const c = { at: 0, ttlMs: 3_600_000, tokens: 312_400 };
    expect(coldLine(c, 75 * 60_000, true)).toBe('Cache expired (idle 1h 15m): your next message re-writes ~312k tokens · to start small, run /tokenmind-handoff, then /clear');
    expect(coldLine(c, 7 * 60_000, false)).toBe('Cache expired (idle 7 min): your next message re-writes ~312k tokens · run /clear to start small');
  });

  it('the token ledger counts cold starts after a break, and not a busy stretch', () => {
    let n = 0;
    const req = (at: string, write: number, read: number, ttl: '5m' | '1h') =>
      JSON.stringify({ type: 'assistant', timestamp: at, message: { id: `m${n++}`, usage: { input_tokens: 2, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: 10, cache_creation: ttl === '1h' ? { ephemeral_1h_input_tokens: write } : { ephemeral_5m_input_tokens: write } }, content: [] } });
    const l = analyzeTranscript([
      req('2026-12-17T10:00:00.000Z', 120_000, 0, '1h'),
      req('2026-12-17T10:30:00.000Z', 2000, 120_000, '1h'), // within the hour: warm
      req('2026-12-17T12:00:00.000Z', 122_000, 0, '1h'), // 90 min later: cold
      req('2026-12-17T12:01:00.000Z', 1000, 122_000, '5m'),
      req('2026-12-17T12:03:00.000Z', 1000, 123_000, '5m'), // within 5 min: warm
      req('2026-12-17T12:20:00.000Z', 30_000, 0, '5m'), // cold, but too small to count
    ]);
    expect(l.coldStarts).toEqual({ requests: 1, tokensRewritten: 122_000, idleMinutes: [90] });
  });
});
