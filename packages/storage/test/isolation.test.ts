import { describe, expect, it } from 'vitest';
import { always, memStore, ws } from './helpers.ts';

function twoProjects() {
  const s = memStore();
  const a = s.projects.upsertFromWorkspace(ws('/w/a', { repoFingerprint: 'git-root:a' }), always).project;
  const b = s.projects.upsertFromWorkspace(ws('/w/b', { repoFingerprint: 'git-root:b' }), always).project;
  return { s, a, b };
}

describe('project isolation', () => {
  it('does not expose another project’s conversation or session', () => {
    const { s, a, b } = twoProjects();
    const conv = s.conversations.create(a.id, 'auth work');
    const { session } = s.sessions.register({
      projectId: a.id, logicalConversationId: conv.id, provider: 'claude-code', providerSessionId: 'p1',
      mode: 'native', startSource: 'startup', model: null, branch: null, worktreePath: null,
    });
    expect(() => s.conversations.get(b.id, conv.id)).toThrow(/not found/);
    expect(() => s.sessions.get(b.id, session.id)).toThrow(/not found/);
    expect(s.conversations.list(b.id)).toEqual([]);
    expect(s.sessions.listByProject(b.id)).toEqual([]);
  });

  it('memory search never crosses projects', () => {
    const { s, a, b } = twoProjects();
    s.memory.create({ projectId: a.id, category: 'decision', summary: 'JWT refresh tokens rotate daily' });
    expect(s.memory.search(a.id, 'refresh tokens')).toHaveLength(1);
    expect(s.memory.search(b.id, 'refresh tokens')).toEqual([]);
  });

  it('memory update and delete are project-scoped', () => {
    const { s, a, b } = twoProjects();
    const m = s.memory.create({ projectId: a.id, category: 'convention', summary: 'tabs not spaces' });
    expect(() => s.memory.update(b.id, m.id, { summary: 'hijack' })).toThrow(/not found/);
    expect(() => s.memory.delete(b.id, m.id)).toThrow(/not found/);
    expect(s.memory.get(a.id, m.id).summary).toBe('tabs not spaces');
  });

  it('event listing can be scoped to a project', () => {
    const { s, a, b } = twoProjects();
    const base = { sessionId: null, type: 'hook', hookEventName: 'Stop', occurredAt: 't', receivedAt: 't', claudeCodeVersion: null, payload: {} };
    s.events.insert({ ...base, id: 'e1', dedupeKey: 'k1', projectId: a.id });
    s.events.insert({ ...base, id: 'e2', dedupeKey: 'k2', projectId: b.id });
    expect(s.events.listAfter(0, { projectId: a.id }).map((e) => e.id)).toEqual(['e1']);
  });
});
