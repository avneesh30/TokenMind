import { mkdtemp, mkdir, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execArgs, resolveWorkspace } from '../src/index.ts';

let tmp: string;
const git = (cwd: string, ...args: string[]) =>
  execArgs('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args]);

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tm-ws-')));
});
afterAll(async () => {
  const { rm } = await import('node:fs/promises');
  await rm(tmp, { recursive: true, force: true });
});

describe('resolveWorkspace', () => {
  it('handles a non-Git directory', async () => {
    const dir = path.join(tmp, 'plain');
    await mkdir(dir);
    const ws = await resolveWorkspace(dir);
    expect(ws).toMatchObject({ isGit: false, rootPath: dir, repoFingerprint: null });
  });

  it('resolves the Git root from a subdirectory, with branch, head and fingerprint', async () => {
    const repo = path.join(tmp, 'repo');
    await mkdir(path.join(repo, 'src', 'deep'), { recursive: true });
    await git(repo, 'init', '-q', '-b', 'main');
    await writeFile(path.join(repo, 'a.txt'), 'a');
    await git(repo, 'add', '.');
    await git(repo, 'commit', '-q', '-m', 'init');
    const ws = await resolveWorkspace(path.join(repo, 'src', 'deep'));
    expect(ws.isGit).toBe(true);
    expect(ws.rootPath).toBe(repo);
    expect(ws.branch).toBe('main');
    expect(ws.head).toMatch(/^[0-9a-f]{40}$/);
    expect(ws.repoFingerprint).toMatch(/^git-root:[0-9a-f]{40}$/);
    expect(ws.isWorktree).toBe(false);
  });

  it('resolves symlinks to the canonical path', async () => {
    const link = path.join(tmp, 'repo-link');
    await symlink(path.join(tmp, 'repo'), link);
    expect((await resolveWorkspace(link)).rootPath).toBe(path.join(tmp, 'repo'));
  });

  it('identifies a worktree as a separate root with the same repository fingerprint', async () => {
    const repo = path.join(tmp, 'repo');
    const wt = path.join(tmp, 'repo-wt');
    const res = await git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
    expect(res.ok).toBe(true);
    const [main, other] = await Promise.all([resolveWorkspace(repo), resolveWorkspace(wt)]);
    expect(other.rootPath).toBe(wt);
    expect(other.isWorktree).toBe(true);
    expect(other.gitCommonDir).toBe(main.gitCommonDir);
    expect(other.repoFingerprint).toBe(main.repoFingerprint);
    expect(other.branch).toBe('feature');
  });

  it('keeps the fingerprint after the checkout is renamed', async () => {
    const before = await resolveWorkspace(path.join(tmp, 'repo'));
    await git(path.join(tmp, 'repo'), 'worktree', 'remove', '--force', path.join(tmp, 'repo-wt'));
    await rename(path.join(tmp, 'repo'), path.join(tmp, 'renamed'));
    const after = await resolveWorkspace(path.join(tmp, 'renamed'));
    expect(after.repoFingerprint).toBe(before.repoFingerprint);
    expect(after.rootPath).toBe(path.join(tmp, 'renamed'));
  });

  it('rejects relative and missing paths', async () => {
    await expect(resolveWorkspace('relative/dir')).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(resolveWorkspace(path.join(tmp, 'missing'))).rejects.toMatchObject({ code: 'path_not_found' });
  });
});
