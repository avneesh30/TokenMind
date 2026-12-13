import type { WorkspaceIdentity } from '@tokenmind/core';
import { Store } from '../src/index.ts';

export function memStore(): Store {
  return Store.open(':memory:');
}

export function ws(rootPath: string, over: Partial<WorkspaceIdentity> = {}): WorkspaceIdentity {
  return {
    cwd: rootPath,
    rootPath,
    isGit: true,
    gitCommonDir: `${rootPath}/.git`,
    isWorktree: false,
    repoFingerprint: `git-root:${'a'.repeat(40)}`,
    branch: 'main',
    head: null,
    ...over,
  };
}

export const always = () => true;
export const never = () => false;
