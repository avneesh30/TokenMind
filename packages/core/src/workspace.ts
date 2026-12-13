import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { TokenMindError } from './errors.ts';
import { execArgs } from './exec.ts';
import { sha256 } from './ids.ts';

export interface WorkspaceIdentity {
  /** Canonical (realpath) form of the directory the session started in. */
  cwd: string;
  /** Canonical project root: Git top level, or the directory itself when not in Git. */
  rootPath: string;
  isGit: boolean;
  /** Shared Git directory; identical for every worktree of one repository. */
  gitCommonDir: string | null;
  isWorktree: boolean;
  /** Stable repository identity used to recognise renamed or moved checkouts. */
  repoFingerprint: string | null;
  branch: string | null;
  head: string | null;
}

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

/**
 * Resolve the canonical workspace for a directory without scanning the repository (§4).
 * Symlinks are resolved; nested repositories resolve to the nearest Git root.
 */
export async function resolveWorkspace(dir: string, opts: { git?: string; timeoutMs?: number } = {}): Promise<WorkspaceIdentity> {
  if (!path.isAbsolute(dir)) throw new TokenMindError('invalid_path', 'Workspace path must be absolute', 422);
  let real: string;
  try {
    real = await realpath(dir);
  } catch {
    throw new TokenMindError('path_not_found', `Directory does not exist: ${dir}`, 404);
  }
  const st = await stat(real);
  if (!st.isDirectory()) throw new TokenMindError('not_a_directory', `Not a directory: ${dir}`, 422);

  const git = opts.git ?? 'git';
  const run = (args: string[]) => execArgs(git, ['-C', real, ...args], { timeoutMs: opts.timeoutMs ?? 3000, env: GIT_ENV });

  const top = await run(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (!top.ok) {
    return { cwd: real, rootPath: real, isGit: false, gitCommonDir: null, isWorktree: false, repoFingerprint: null, branch: null, head: null };
  }
  const [toplevelRaw, commonRaw] = top.stdout.split('\n');
  if (!toplevelRaw || !commonRaw) {
    // Inside a .git directory or a bare repository: treat as non-Git.
    return { cwd: real, rootPath: real, isGit: false, gitCommonDir: null, isWorktree: false, repoFingerprint: null, branch: null, head: null };
  }
  const rootPath = await realpath(toplevelRaw);
  const gitCommonDir = await realpath(commonRaw).catch(() => commonRaw);
  const isWorktree = gitCommonDir !== (await realpath(path.join(rootPath, '.git')).catch(() => path.join(rootPath, '.git')));

  const [branchRes, headRes, rootsRes] = await Promise.all([
    run(['symbolic-ref', '--short', '-q', 'HEAD']),
    run(['rev-parse', '-q', '--verify', 'HEAD']),
    run(['rev-list', '--max-parents=0', 'HEAD']),
  ]);
  const roots = rootsRes.ok ? rootsRes.stdout.split('\n').filter(Boolean).sort() : [];
  const repoFingerprint = roots[0] ? `git-root:${roots[0]}` : `git-dir:${sha256(gitCommonDir).slice(0, 32)}`;

  return {
    cwd: real,
    rootPath,
    isGit: true,
    gitCommonDir,
    isWorktree,
    repoFingerprint,
    branch: branchRes.ok && branchRes.stdout ? branchRes.stdout : null,
    head: headRes.ok && headRes.stdout ? headRes.stdout : null,
  };
}
