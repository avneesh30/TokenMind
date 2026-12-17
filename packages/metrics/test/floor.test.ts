import { describe, expect, it } from 'vitest';
import { analyzeFloor, floorGroup, floorReport, skillSource, toolSource } from '../src/floor.ts';

// Made-up transcript records, in the shape Claude Code writes them.
const j = (o: unknown) => JSON.stringify(o);
const shape = (tools: Array<{ name: string; size: number }>, system = 'S'.repeat(400)) =>
  j({ type: 'api-request-shape', timestamp: '2026-12-17T10:00:00.000Z', shape: { system: [{ type: 'text', text: system }], tools: tools.map((t) => ({ name: t.name, description: 'd'.repeat(t.size) })) } });
const attach = (a: Record<string, unknown>) => j({ type: 'attachment', timestamp: '2026-12-17T10:00:01.000Z', attachment: a });
const call = (id: string, name: string, input: Record<string, unknown> = {}) =>
  j({ type: 'assistant', timestamp: '2026-12-17T10:00:02.000Z', message: { id, usage: { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 1 }, content: [{ type: 'tool_use', id: `t-${id}`, name, input }] } });

const SESSION = [
  shape([
    { name: 'Bash', size: 800 },
    { name: 'mcp__browser__click', size: 400 },
    { name: 'mcp__ccd_turn__update_plan', size: 200 },
  ]),
  attach({ type: 'deferred_tools_delta', addedNames: ['mcp__maker__a', 'mcp__maker__b', 'mcp__0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7__x'], addedLines: ['mcp__maker__a', 'mcp__maker__b', 'mcp__0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7__x'], removedNames: [] }),
  attach({ type: 'mcp_instructions_delta', addedNames: ['maker', '0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7', 'plugin:helper:helper'], addedBlocks: ['M'.repeat(2000), 'This connector is named "Drawing Board".', 'h'.repeat(40)], removedNames: [] }),
  attach({ type: 'skill_listing', isInitial: true, content: `- seo:audit: ${'a'.repeat(300)}\n- loop: run a prompt on a timer\n- helper:tidy: tidy up` }),
  attach({ type: 'agent_listing_delta', addedTypes: ['Explore', 'seo:writer'], addedLines: ['- Explore: search', `- seo:writer: ${'w'.repeat(100)}`], removedTypes: [] }),
  attach({ type: 'instructions', files: [{ path: '/p/CLAUDE.md', content: 'c'.repeat(120) }] }),
  call('m1', 'mcp__browser__click'),
  call('m2', 'Skill', { skill: 'helper:tidy' }),
  call('m3', 'mcp__plugin_helper_helper__run'),
  j({ type: 'user', timestamp: '2026-12-17T10:00:03.000Z', message: { role: 'user', content: '<command-name>/seo:audit</command-name>' } }),
];

describe('fixed load', () => {
  it('names where each part comes from', () => {
    expect([toolSource('Read'), toolSource('mcp__maker__a'), skillSource('seo:audit'), skillSource('loop')]).toEqual(['claude-code', 'mcp:maker', 'plugin:seo', 'skills:standalone']);
    expect([floorGroup('claude-code'), floorGroup('claude-md'), floorGroup('mcp:ccd_turn'), floorGroup('mcp:Claude_Browser'), floorGroup('mcp:maker')]).toEqual(['core', 'core', 'app', 'app', 'yours']);
  });

  it('splits the load by source and counts what the session used, from names and sizes only', () => {
    const f = analyzeFloor(SESSION);
    expect(f.requests).toBe(3);
    expect(f.firstRequest).toBe(1002);
    expect(f.uses).toEqual({ 'mcp:browser': 1, 'plugin:helper': 1, 'mcp:plugin_helper_helper': 1, 'plugin:seo': 1 });
    expect(f.labels).toEqual({ '0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7': 'Drawing Board' });
    const maker = f.parts!.filter((p) => p.source === 'mcp:maker');
    expect(maker.map((p) => [p.kind, p.tokens])).toEqual([['deferred_tools', 7], ['mcp_instructions', 500]]);
    expect(JSON.stringify(f)).not.toContain('MMMM');
  });

  it('reports what you added and did not use, apart from Claude Code and the app', () => {
    const r = floorReport([analyzeFloor(SESSION)]);
    expect(r.state).toBe('measured');
    const by = Object.fromEntries(r.rows.map((x) => [x.source, x]));
    expect(by['mcp:maker']).toMatchObject({ label: 'MCP server maker', uses: 0, group: 'yours' });
    expect(by['mcp:0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7']!.label).toBe('MCP server Drawing Board');
    expect(by['mcp:plugin_helper_helper']).toMatchObject({ label: 'MCP server helper (plugin helper)', uses: 1 });
    expect(by['plugin:seo']).toMatchObject({ uses: 1, sessionsUsedIn: 1 });
    expect(by['mcp:ccd_turn']!.group).toBe('app');
    expect(by['claude-md']!.group).toBe('core');
    const unused = r.rows.filter((x) => x.group === 'yours' && x.uses === 0);
    expect(r.unusedTokens).toBe(unused.reduce((n, x) => n + x.tokens, 0));
    expect(unused.map((x) => x.source)).toContain('mcp:maker');
    expect(r.rows[0]!.group).toBe('yours');
  });

  it('starts the listings over at a compaction, and keeps uses from every session', () => {
    const after = [
      ...SESSION,
      j({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-17T11:00:00.000Z' }),
      attach({ type: 'deferred_tools_delta', addedNames: ['mcp__maker__a'], addedLines: ['mcp__maker__a'], removedNames: [] }),
    ];
    const f = analyzeFloor(after);
    expect(f.parts!.filter((p) => p.kind === 'deferred_tools').map((p) => p.source)).toEqual(['mcp:maker']);
    expect(f.parts!.some((p) => p.kind === 'mcp_instructions')).toBe(false);
    const older = analyzeFloor([call('o1', 'mcp__maker__a')]);
    expect(older.parts).toBeNull();
    const r = floorReport([f, older]);
    expect(r.rows.find((x) => x.source === 'mcp:maker')).toMatchObject({ uses: 1, sessionsUsedIn: 1 });
    expect(r.sessionsRead).toBe(2);
  });

  it('is unknown, not guessed, when no transcript recorded the load', () => {
    const r = floorReport([analyzeFloor([call('m1', 'Read'), 'not json'])]);
    expect(r).toMatchObject({ state: 'unknown', totalTokens: 0, rows: [], unusedTokens: 0 });
  });
});
