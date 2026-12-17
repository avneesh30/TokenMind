import { describe, expect, it } from 'vitest';
import { analyzeTranscript } from '../src/ledger.ts';

// A made-up transcript, line by line as Claude Code writes it.
let n = 0;
const at = () => `2026-12-17T10:00:${String(n++).padStart(2, '0')}.000Z`;
const assistant = (id: string, ctx: [number, number, number], output: number, tools: Array<{ id: string; name: string; path?: string }> = [], side = false) =>
  JSON.stringify({
    type: 'assistant',
    isSidechain: side,
    timestamp: at(),
    message: {
      id,
      model: 'claude-opus-5-5',
      usage: { input_tokens: ctx[0], cache_creation_input_tokens: ctx[1], cache_read_input_tokens: ctx[2], output_tokens: output },
      content: tools.map((t) => ({ type: 'tool_use', id: t.id, name: t.name, input: t.path ? { file_path: t.path } : {} })),
    },
  });
const result = (toolUseId: string, isError = false) =>
  JSON.stringify({ type: 'user', timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content: 'ok' }] } });
const prompt = (text: string, extra: Record<string, unknown> = {}) => JSON.stringify({ type: 'user', timestamp: at(), ...extra, message: { role: 'user', content: text } });
const compact = () => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: at(), compactMetadata: { trigger: 'auto', preTokens: 300 } });

describe('token ledger', () => {
  it('counts each API message once, keeps subagents apart, and measures the context sent each time', () => {
    const lines = [
      prompt('add the login page'),
      // One message written over two lines: counted once, the later usage wins.
      assistant('m1', [10, 1000, 0], 5),
      assistant('m1', [10, 1000, 0], 50, [{ id: 't1', name: 'Read', path: '/p/a.ts' }]),
      result('t1'),
      assistant('m2', [5, 200, 1010], 40),
      assistant('s1', [3, 100, 0], 7, [], true),
      'not json',
    ];
    const l = analyzeTranscript(lines);
    expect(l.requests).toBe(2);
    expect(l.tokens).toEqual({ input: 15, cacheWrite: 1200, cacheRead: 1010, output: 90 });
    expect(l.subagent).toEqual({ requests: 1, tokens: { input: 3, cacheWrite: 100, cacheRead: 0, output: 7 } });
    expect(l.context).toEqual({ first: 1010, average: 1113, median: 1215, p90: 1215, max: 1215 });
    expect(l.lines).toEqual({ read: 7, unreadable: 1 });
    expect(l.models).toEqual({ 'claude-opus-5-5': 3 });
  });

  it('a file read again that Claude did not change is a re-read; one it edited in between is not', () => {
    const l = analyzeTranscript([
      assistant('m1', [1, 1, 1], 1, [{ id: 'r1', name: 'Read', path: '/p/a.ts' }, { id: 'r2', name: 'Read', path: '/p/b.ts' }]),
      result('r1'),
      result('r2'),
      assistant('m2', [1, 1, 1], 1, [{ id: 'e1', name: 'Edit', path: '/p/b.ts' }]),
      result('e1'),
      assistant('m3', [1, 1, 1], 1, [{ id: 'r3', name: 'Read', path: '/p/a.ts' }, { id: 'r4', name: 'Read', path: '/p/b.ts' }, { id: 'x', name: 'Bash' }]),
      result('r3'),
      result('r4'),
      result('x', true),
    ]);
    expect(l.signals).toEqual({ toolCalls: 6, toolErrors: 1, reReads: 1, prompts: 0, corrections: 0 });
  });

  it('compares the work before and after each compaction: context, re-reads of earlier files, errors, corrections', () => {
    const l = analyzeTranscript([
      prompt('build the report'),
      assistant('m1', [1, 0, 3000], 1, [{ id: 'r1', name: 'Read', path: '/p/report.ts' }]),
      result('r1'),
      compact(),
      prompt('This session is being continued from a previous conversation…', { isCompactSummary: true }),
      prompt('<system-reminder>note</system-reminder>'),
      assistant('m2', [1, 0, 900], 1, [{ id: 'r2', name: 'Read', path: '/p/report.ts' }, { id: 'b1', name: 'Bash' }]),
      result('r2'),
      result('b1', true),
      prompt('that is wrong, undo it'),
      prompt('yeh galat hai'),
      prompt('ok continue'),
    ]);
    expect(l.boundaries).toHaveLength(1);
    const b = l.boundaries[0]!;
    expect([b.trigger, b.contextBefore, b.contextAfter]).toEqual(['auto', 3001, 901]);
    expect(b.before).toEqual({ toolCalls: 1, toolErrors: 0, reReads: 0, prompts: 1, corrections: 0 });
    expect(b.after).toEqual({ toolCalls: 2, toolErrors: 1, reReads: 1, prompts: 3, corrections: 2 });
    expect(b.reReadsOfEarlierFiles).toBe(1);
    expect(l.signals.prompts).toBe(4);
  });

  it('an empty or unreadable transcript gives zeros and unknowns, never made-up figures', () => {
    const l = analyzeTranscript(['', '{bad']);
    expect(l.requests).toBe(0);
    expect(l.context).toEqual({ first: null, average: null, median: null, p90: null, max: null });
    expect(l.boundaries).toEqual([]);
  });
});
