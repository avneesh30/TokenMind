import { describe, expect, it } from 'vitest';
import { always, memStore, ws } from './helpers.ts';

describe('settings', () => {
  it('layers project overrides on global ones and validates before saving', () => {
    const s = memStore();
    const p = s.projects.upsertFromWorkspace(ws('/w/p'), always).project;
    s.settings.updateGlobal({ handoffThreshold: 85 });
    s.settings.updateProject(p.id, { prepareThreshold: 60, budgets: { startupMemoryTokens: 800 } });
    const eff = s.settings.resolve(p.id);
    expect(eff).toMatchObject({ prepareThreshold: 60, handoffThreshold: 85 });
    expect(eff.budgets).toMatchObject({ startupMemoryTokens: 800, continuationPacketTokens: 3000 });
    expect(s.settings.resolve().prepareThreshold).toBe(70);
    expect(() => s.settings.updateProject(p.id, { prepareThreshold: 90 })).toThrow(/invalid/i);
    expect(s.settings.resolve(p.id).prepareThreshold).toBe(60);
  });
});

describe('workspace leases', () => {
  it('allows one holder until the lease expires', () => {
    const s = memStore();
    const p = s.projects.upsertFromWorkspace(ws('/w/p'), always).project;
    const t0 = new Date('2026-12-13T10:00:00Z');
    expect(s.leases.acquire('/w/p', p.id, 'writer-a', 'managed', 60_000, t0)).toBe(true);
    expect(s.leases.acquire('/w/p', p.id, 'writer-b', 'managed', 60_000, t0)).toBe(false);
    expect(s.leases.acquire('/w/p', p.id, 'writer-a', 'managed', 60_000, t0)).toBe(true);
    const later = new Date(t0.getTime() + 61_000);
    expect(s.leases.acquire('/w/p', p.id, 'writer-b', 'managed', 60_000, later)).toBe(true);
    expect(s.leases.holder('/w/p', later)).toBe('writer-b');
    expect(s.leases.release('/w/p', 'writer-a')).toBe(false);
  });
});

describe('memory full-text index', () => {
  it('stays in sync on update, invalidation and delete', () => {
    const s = memStore();
    const p = s.projects.upsertFromWorkspace(ws('/w/p'), always).project;
    const m = s.memory.create({ projectId: p.id, category: 'error_solution', summary: 'Vite HMR breaks on symlinked packages', body: 'use preserveSymlinks' });
    expect(s.memory.search(p.id, 'symlinked')).toHaveLength(1);
    s.memory.update(p.id, m.id, { summary: 'Webpack cache invalidation fix' });
    expect(s.memory.search(p.id, 'symlinked')).toHaveLength(0);
    expect(s.memory.search(p.id, 'webpack')).toHaveLength(1);
    s.memory.update(p.id, m.id, { status: 'invalidated' });
    expect(s.memory.search(p.id, 'webpack')).toHaveLength(0);
    s.memory.delete(p.id, m.id);
    s.ftsIntegrityCheck();
  });

  it('treats FTS syntax in user text as plain words', () => {
    const s = memStore();
    const p = s.projects.upsertFromWorkspace(ws('/w/p'), always).project;
    s.memory.create({ projectId: p.id, category: 'decision', summary: 'auth uses NEAR cookies' });
    expect(() => s.memory.search(p.id, 'NEAR( "auth" OR * ^')).not.toThrow();
    expect(s.memory.search(p.id, '   ')).toEqual([]);
  });

  it('ranks pinned records first', () => {
    const s = memStore();
    const p = s.projects.upsertFromWorkspace(ws('/w/p'), always).project;
    s.memory.create({ projectId: p.id, category: 'decision', summary: 'database database database choice' });
    const pinned = s.memory.create({ projectId: p.id, category: 'convention', summary: 'database naming', pinned: true });
    expect(s.memory.search(p.id, 'database')[0]?.id).toBe(pinned.id);
  });
});
