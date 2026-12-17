import { describe, expect, it } from 'vitest';
import { analyzeFloor, analyzeTranscript, floorReport } from '@tokenmind/metrics';
import { floorText, ledgerText, short } from '../src/commands/ledger.ts';

describe('tokenmind ledger', () => {
  it('writes token figures short and keeps unknown as unknown', () => {
    expect([short(null), short(3032), short(74_989), short(322_100_000)]).toEqual(['unknown', '3,032', '75k', '322.1M']);
  });

  it('prints requests, tokens, context, each compaction and the whole-session signals', () => {
    const l = analyzeTranscript([
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-17T10:00:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 300_000, output_tokens: 10 }, content: [] } }),
      JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-17T10:01:00.000Z', compactMetadata: { trigger: 'auto' } }),
      JSON.stringify({ type: 'assistant', timestamp: '2026-12-17T10:02:00.000Z', message: { id: 'm2', model: 'claude-opus-5-5', usage: { input_tokens: 1, cache_creation_input_tokens: 90_000, cache_read_input_tokens: 0, output_tokens: 10 }, content: [] } }),
    ]);
    const text = ledgerText('crm · session #2', l, ['a note']);
    expect(text).toContain('Requests: 2 main, 0 subagent');
    expect(text).toContain('Context sent per request: first 300k');
    expect(text).toContain('Compactions: 1');
    expect(text).toContain('12-17 10:01 auto  300k → 90k');
    expect(text).toContain('· a note');
  });

  it('prints the fixed load with what you added and did not use first, and says when it is unknown', () => {
    const f = analyzeFloor([
      JSON.stringify({ type: 'api-request-shape', shape: { system: [{ text: 's'.repeat(4000) }], tools: [{ name: 'mcp__maker__draw', description: 'd'.repeat(8000) }, { name: 'Read', description: 'r'.repeat(2000) }] } }),
      JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 1, cache_read_input_tokens: 4000 }, content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } }),
    ]);
    const text = floorText('crm', { projectId: 'p', reason: null, notes: ['a note'], ...floorReport([f]) });
    expect(text).toContain('Added by you, not used in these sessions: ~2,011 per request');
    expect(text).toContain('MCP server maker · not used (tools 2,011)');
    expect(text).toContain("Claude Code measured 4,001 for the newest session's first request");
    expect(text).toContain('Claude Code itself:');
    expect(text).toContain('· a note');
    expect(floorText('crm', { projectId: 'p', reason: 'No transcript found.', notes: [], ...floorReport([]) })).toBe('crm · fixed load: unknown (No transcript found.)');
  });
});
