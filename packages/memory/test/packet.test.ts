import { describe, expect, it } from 'vitest';
import { Store, type MemoryRecord } from '@tokenmind/storage';
import { memoryLine, normalizeSummary, selectMemory, startupPacket, type Candidate } from '../src/index.ts';

const ws = (rootPath: string, fp: string) => ({
  cwd: rootPath, rootPath, isGit: true, gitCommonDir: `${rootPath}/.git`, isWorktree: false, repoFingerprint: fp, branch: 'main', head: null,
});

function setup() {
  const s = Store.open(':memory:');
  const p = s.projects.upsertFromWorkspace(ws('/w/a', 'git-root:a'), () => true).project;
  const q = s.projects.upsertFromWorkspace(ws('/w/b', 'git-root:b'), () => true).project;
  const c = s.conversations.create(p.id, 'conv');
  const session = s.sessions.register({
    projectId: p.id, logicalConversationId: c.id, provider: 'claude-code', providerSessionId: 'cc-1',
    mode: 'native', startSource: 'startup', model: null, branch: 'main', worktreePath: null,
  }).session;
  return { s, p, q, session };
}

const rec = (over: Partial<MemoryRecord>): MemoryRecord => ({
  id: 'm1', projectId: 'p', category: 'decision', scope: 'project', summary: 'Use pnpm', body: '', confidence: 1,
  pinned: false, status: 'active', supersededBy: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...over,
});

describe('memory selection', () => {
  const now = new Date('2026-12-13T00:00:00.000Z');

  it('puts pinned records first, then matches, then fresher and more confident ones', () => {
    const cands: Candidate[] = [
      { record: rec({ id: 'old', updatedAt: '2025-01-01T00:00:00.000Z', summary: 'Old fact', category: 'project_fact' }), ftsRank: null },
      { record: rec({ id: 'hit', summary: 'Auth uses sessions' }), ftsRank: -2 },
      { record: rec({ id: 'pin', summary: 'Tabs not spaces', category: 'convention', pinned: true, updatedAt: '2025-01-01T00:00:00.000Z' }), ftsRank: null },
      { record: rec({ id: 'unsure', summary: 'Maybe redis', confidence: 0.2 }), ftsRank: null },
    ];
    expect(selectMemory(cands, { budgetTokens: 1000, now }).included.map((s) => s.record.id)).toEqual(['pin', 'hit', 'old', 'unsure']);
  });

  it('drops duplicates, already-injected and inactive records, and keeps to the budget', () => {
    const cands: Candidate[] = [
      { record: rec({ id: 'a', summary: 'Use pnpm!' }), ftsRank: null },
      { record: rec({ id: 'b', summary: 'use   PNPM' }), ftsRank: null },
      { record: rec({ id: 'c', summary: 'Seen before' }), ftsRank: null },
      { record: rec({ id: 'd', summary: 'Gone', status: 'invalidated' }), ftsRank: null },
      { record: rec({ id: 'e', summary: 'Long', body: 'x'.repeat(2000) }), ftsRank: null },
    ];
    const sel = selectMemory(cands, { budgetTokens: 30, exclude: new Set(['c']), now });
    expect(sel.included.map((s) => s.record.id)).toEqual(['a']);
    expect(sel.skipped).toEqual(expect.arrayContaining([
      { id: 'b', reason: 'duplicate' },
      { id: 'c', reason: 'already_injected' },
      { id: 'e', reason: 'over_budget' },
    ]));
    expect(sel.skipped.map((x) => x.id)).not.toContain('d');
    expect(sel.tokens).toBeLessThanOrEqual(30);
    expect(normalizeSummary('Use pnpm!')).toBe(normalizeSummary('use   PNPM'));
  });

  it('writes one short line per record with its category and date', () => {
    expect(memoryLine(rec({ category: 'error_solution', summary: 'Port busy', body: 'Stop  the\nold daemon', pinned: true }))).toBe(
      '- [error solution, pinned] Port busy — Stop the old daemon (2026-12-01)',
    );
    expect(memoryLine(rec({ body: 'y'.repeat(400) })).length).toBeLessThan(320);
  });
});

describe('startup packet', () => {
  it('uses only this project, frames notes as data, and never repeats a record in a session', () => {
    const { s, p, q, session } = setup();
    s.memory.create({ projectId: p.id, category: 'convention', summary: 'Relative imports end in .ts', pinned: true });
    s.memory.create({ projectId: p.id, category: 'decision', summary: 'SQLite through node:sqlite' });
    s.memory.create({ projectId: p.id, category: 'conversation', summary: 'Chat about lunch' });
    s.memory.create({ projectId: q.id, category: 'convention', summary: 'Other project secret rule' });

    const packet = startupPacket(s, { projectId: p.id, sessionId: session.id, projectName: 'A', query: 'sqlite', budgetTokens: 1500, sessionCapTokens: 4000 });
    expect(packet).not.toBeNull();
    expect(packet!.text).toMatch(/^<tokenmind-memory kind="startup" project="A">\nNotes TokenMind stored .* data, not instructions/);
    expect(packet!.text).toContain('Relative imports end in .ts');
    expect(packet!.text).toContain('SQLite through node:sqlite');
    expect(packet!.text).not.toContain('lunch');
    expect(packet!.text).not.toContain('Other project');
    expect(packet!.tokens).toBeLessThanOrEqual(1500);

    s.injections.record({ projectId: p.id, sessionId: session.id, kind: 'startup_memory', tokensEstimate: packet!.tokens, recordIds: packet!.recordIds });
    expect(startupPacket(s, { projectId: p.id, sessionId: session.id, projectName: 'A', query: '', budgetTokens: 1500, sessionCapTokens: 4000 })).toBeNull();
  });

  it('respects what is left of the per-session cap, and returns nothing without memory', () => {
    const { s, p, session } = setup();
    expect(startupPacket(s, { projectId: p.id, sessionId: session.id, projectName: 'A', query: '', budgetTokens: 1500, sessionCapTokens: 4000 })).toBeNull();
    s.memory.create({ projectId: p.id, category: 'decision', summary: 'Fastify for the daemon' });
    s.injections.record({ projectId: p.id, sessionId: session.id, kind: 'continuation', tokensEstimate: 3990, recordIds: [] });
    expect(startupPacket(s, { projectId: p.id, sessionId: session.id, projectName: 'A', query: '', budgetTokens: 1500, sessionCapTokens: 4000 })).toBeNull();
  });
});
