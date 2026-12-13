import { str, type Db } from './db.ts';

/** Durable single-writer lease per workspace (§5). Expired leases can be taken over. */
export class LeasesRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  acquire(workspacePath: string, projectId: string, holder: string, purpose: string, ttlMs: number, now = new Date()): boolean {
    return this.db.tx(() => {
      const current = this.db.get('SELECT holder, expires_at FROM workspace_leases WHERE workspace_path = $w', { w: workspacePath });
      if (current && str(current.holder) !== holder && new Date(str(current.expires_at)) > now) return false;
      this.db.run(
        `INSERT INTO workspace_leases (workspace_path, project_id, holder, purpose, acquired_at, expires_at)
         VALUES ($w, $p, $h, $purpose, $a, $e)
         ON CONFLICT (workspace_path) DO UPDATE SET project_id = excluded.project_id, holder = excluded.holder,
           purpose = excluded.purpose, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at`,
        { w: workspacePath, p: projectId, h: holder, purpose, a: now.toISOString(), e: new Date(now.getTime() + ttlMs).toISOString() },
      );
      return true;
    });
  }

  release(workspacePath: string, holder: string): boolean {
    return this.db.run('DELETE FROM workspace_leases WHERE workspace_path = $w AND holder = $h', { w: workspacePath, h: holder }).changes > 0;
  }

  holder(workspacePath: string, now = new Date()): string | null {
    const r = this.db.get('SELECT holder, expires_at FROM workspace_leases WHERE workspace_path = $w', { w: workspacePath });
    if (!r || new Date(str(r.expires_at)) <= now) return null;
    return str(r.holder);
  }
}
