import path from 'node:path';
import type { Project } from '@tokenmind/contracts';
import { NotFoundError, newId, nowIso, type WorkspaceIdentity } from '@tokenmind/core';
import { bool, str, strOrNull, type Db, type Row } from './db.ts';

export function toProject(r: Row): Project {
  return {
    id: str(r.id),
    displayName: str(r.display_name),
    rootPath: str(r.root_path),
    isGit: bool(r.is_git),
    gitCommonDir: strOrNull(r.git_common_dir),
    repoFingerprint: strOrNull(r.repo_fingerprint),
    status: str(r.status) as Project['status'],
    createdAt: str(r.created_at),
    lastActivityAt: strOrNull(r.last_activity_at),
  };
}

export interface UpsertResult {
  project: Project;
  created: boolean;
  /** True when an existing project was matched by repository identity after its folder moved. */
  relocated: boolean;
}

export class ProjectsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Find or create the project for a workspace (§4). Matching order:
   * 1. same canonical root;
   * 2. same repository fingerprint whose old main checkout no longer exists (renamed/moved folder).
   * Worktrees are separate projects sharing a fingerprint; they are never merged.
   */
  upsertFromWorkspace(ws: WorkspaceIdentity, rootExists: (p: string) => boolean, displayName?: string): UpsertResult {
    return this.db.tx(() => {
      const now = nowIso();
      const byRoot = this.db.get('SELECT * FROM projects WHERE root_path = $root', { root: ws.rootPath });
      if (byRoot) {
        this.db.run(
          'UPDATE projects SET is_git = $g, git_common_dir = $c, repo_fingerprint = $f, updated_at = $t WHERE id = $id',
          { g: ws.isGit ? 1 : 0, c: ws.gitCommonDir, f: ws.repoFingerprint, t: now, id: str(byRoot.id) },
        );
        return { project: this.get(str(byRoot.id)), created: false, relocated: false };
      }

      if (ws.repoFingerprint && !ws.isWorktree) {
        const candidates = this.db.all('SELECT * FROM projects WHERE repo_fingerprint = $f', { f: ws.repoFingerprint });
        for (const c of candidates) {
          const commonDir = strOrNull(c.git_common_dir);
          const wasMainCheckout = commonDir !== null && path.basename(commonDir) === '.git';
          if (wasMainCheckout && !rootExists(str(c.root_path))) {
            this.db.run('UPDATE projects SET root_path = $root, git_common_dir = $c, updated_at = $t WHERE id = $id', {
              root: ws.rootPath,
              c: ws.gitCommonDir,
              t: now,
              id: str(c.id),
            });
            return { project: this.get(str(c.id)), created: false, relocated: true };
          }
        }
      }

      const id = newId('prj');
      this.db.run(
        `INSERT INTO projects (id, display_name, root_path, is_git, git_common_dir, repo_fingerprint, status, created_at, updated_at)
         VALUES ($id, $name, $root, $g, $c, $f, 'attached', $t, $t)`,
        {
          id,
          name: displayName ?? (path.basename(ws.rootPath) || ws.rootPath),
          root: ws.rootPath,
          g: ws.isGit ? 1 : 0,
          c: ws.gitCommonDir,
          f: ws.repoFingerprint,
          t: now,
        },
      );
      return { project: this.get(id), created: true, relocated: false };
    });
  }

  get(id: string): Project {
    const r = this.db.get('SELECT * FROM projects WHERE id = $id', { id });
    if (!r) throw new NotFoundError('Project', id);
    return toProject(r);
  }

  find(id: string): Project | null {
    const r = this.db.get('SELECT * FROM projects WHERE id = $id', { id });
    return r ? toProject(r) : null;
  }

  list(status?: Project['status']): Project[] {
    const rows = status
      ? this.db.all('SELECT * FROM projects WHERE status = $s ORDER BY COALESCE(last_activity_at, created_at) DESC', { s: status })
      : this.db.all('SELECT * FROM projects ORDER BY COALESCE(last_activity_at, created_at) DESC');
    return rows.map(toProject);
  }

  patch(id: string, patch: { displayName?: string | undefined; status?: Project['status'] | undefined }): Project {
    this.get(id);
    const now = nowIso();
    if (patch.displayName !== undefined) this.db.run('UPDATE projects SET display_name = $n, updated_at = $t WHERE id = $id', { n: patch.displayName, t: now, id });
    if (patch.status !== undefined) this.db.run('UPDATE projects SET status = $s, updated_at = $t WHERE id = $id', { s: patch.status, t: now, id });
    return this.get(id);
  }

  touchActivity(id: string, at = nowIso()): void {
    this.db.run('UPDATE projects SET last_activity_at = $t WHERE id = $id', { t: at, id });
  }

  /** Permanently deletes the project and every project-scoped row (cascade). */
  delete(id: string): void {
    this.get(id);
    this.db.run('DELETE FROM projects WHERE id = $id', { id });
  }
}
