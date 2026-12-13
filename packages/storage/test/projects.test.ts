import { describe, expect, it } from 'vitest';
import { always, memStore, never, ws } from './helpers.ts';

describe('projects', () => {
  it('creates once per canonical root', () => {
    const s = memStore();
    const a = s.projects.upsertFromWorkspace(ws('/w/crm'), always);
    const b = s.projects.upsertFromWorkspace(ws('/w/crm'), always);
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.project.id).toBe(a.project.id);
    expect(a.project.displayName).toBe('crm');
  });

  it('follows a renamed main checkout by repository fingerprint', () => {
    const s = memStore();
    const a = s.projects.upsertFromWorkspace(ws('/w/old-name'), always);
    const moved = s.projects.upsertFromWorkspace(ws('/w/new-name'), never);
    expect(moved.relocated).toBe(true);
    expect(moved.project.id).toBe(a.project.id);
    expect(moved.project.rootPath).toBe('/w/new-name');
  });

  it('does not merge a second checkout while the first still exists', () => {
    const s = memStore();
    const a = s.projects.upsertFromWorkspace(ws('/w/one'), always);
    const b = s.projects.upsertFromWorkspace(ws('/w/two'), always);
    expect(b.created).toBe(true);
    expect(b.project.id).not.toBe(a.project.id);
  });

  it('never merges a worktree into the main project', () => {
    const s = memStore();
    s.projects.upsertFromWorkspace(ws('/w/repo'), always);
    const wt = s.projects.upsertFromWorkspace(ws('/w/repo-wt', { isWorktree: true, gitCommonDir: '/w/repo/.git' }), never);
    expect(wt.created).toBe(true);
    expect(wt.project.repoFingerprint).toBe(`git-root:${'a'.repeat(40)}`);
  });

  it('keeps non-Git directories separate', () => {
    const s = memStore();
    const a = s.projects.upsertFromWorkspace(ws('/w/a', { isGit: false, gitCommonDir: null, repoFingerprint: null }), always);
    const b = s.projects.upsertFromWorkspace(ws('/w/b', { isGit: false, gitCommonDir: null, repoFingerprint: null }), never);
    expect(a.project.id).not.toBe(b.project.id);
  });

  it('patches, detaches and deletes with cascade', () => {
    const s = memStore();
    const { project } = s.projects.upsertFromWorkspace(ws('/w/x'), always);
    expect(s.projects.patch(project.id, { displayName: 'X App', status: 'detached' })).toMatchObject({ displayName: 'X App', status: 'detached' });
    const conv = s.conversations.create(project.id, 'c');
    s.memory.create({ projectId: project.id, category: 'decision', summary: 'use sqlite' });
    s.projects.delete(project.id);
    expect(s.projects.find(project.id)).toBeNull();
    expect(s.db.get('SELECT id FROM logical_conversations WHERE id = $id', { id: conv.id })).toBeUndefined();
    expect(s.db.get('SELECT COUNT(*) AS n FROM memory_records')).toMatchObject({ n: 0 });
  });
});
