import { num, str, strOrNull, type Db, type Row } from './db.ts';

export const SHIELD_CATEGORIES = ['secret', 'pii', 'pfi', 'phi'] as const;
export type ShieldCategory = (typeof SHIELD_CATEGORIES)[number];

/** A hidden value as listed: never the value itself. */
export interface ShieldValueRow {
  n: number;
  kind: string;
  category: ShieldCategory;
  firstSession: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  uses: number;
}

const nowIso = () => new Date().toISOString();

function toRow(r: Row): ShieldValueRow {
  return {
    n: num(r.n),
    kind: str(r.kind),
    category: str(r.category) as ShieldCategory,
    firstSession: strOrNull(r.first_session),
    createdAt: str(r.created_at),
    lastUsedAt: strOrNull(r.last_used_at),
    uses: num(r.uses),
  };
}

/**
 * Secret Shield's stored values, per project. The repo stores what the daemon's vault hands it: an HMAC
 * fingerprint and AES-GCM ciphertext. It never sees a value in the clear.
 */
export class ShieldRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** The number of the value with this fingerprint, adding it with the next free number if it is new. */
  register(projectId: string, v: { fingerprint: string; ciphertext: string; kind: string; category: ShieldCategory; session?: string | null }): { n: number; isNew: boolean } {
    return this.db.tx(() => {
      const known = this.db.get('SELECT n FROM shield_values WHERE project_id = $p AND fingerprint = $f', { p: projectId, f: v.fingerprint });
      if (known) return { n: num(known.n), isNew: false };
      const next = num(this.db.get('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM shield_values WHERE project_id = $p', { p: projectId })?.n ?? 1);
      this.db.run(
        `INSERT INTO shield_values (project_id, n, kind, category, fingerprint, ciphertext, first_session, created_at)
         VALUES ($p, $n, $k, $c, $f, $x, $s, $t)`,
        { p: projectId, n: next, k: v.kind, c: v.category, f: v.fingerprint, x: v.ciphertext, s: v.session ?? null, t: nowIso() },
      );
      return { n: next, isNew: true };
    });
  }

  list(projectId: string): ShieldValueRow[] {
    return this.db.all('SELECT * FROM shield_values WHERE project_id = $p ORDER BY n', { p: projectId }).map(toRow);
  }

  count(projectId: string): number {
    return num(this.db.get('SELECT COUNT(*) AS c FROM shield_values WHERE project_id = $p', { p: projectId })?.c ?? 0);
  }

  /** The ciphertext of value `n`, counting the use. */
  take(projectId: string, n: number): { kind: string; ciphertext: string } | null {
    const r = this.db.get('SELECT kind, ciphertext FROM shield_values WHERE project_id = $p AND n = $n', { p: projectId, n });
    if (!r) return null;
    this.db.run('UPDATE shield_values SET uses = uses + 1, last_used_at = $t WHERE project_id = $p AND n = $n', { p: projectId, n, t: nowIso() });
    return { kind: str(r.kind), ciphertext: str(r.ciphertext) };
  }

  /** Every ciphertext of a project, for masking text with all of its known values. */
  ciphertexts(projectId: string, limit = 5000): Array<{ n: number; kind: string; category: ShieldCategory; ciphertext: string }> {
    return this.db
      .all('SELECT n, kind, category, ciphertext FROM shield_values WHERE project_id = $p ORDER BY n DESC LIMIT $l', { p: projectId, l: limit })
      .map((r) => ({ n: num(r.n), kind: str(r.kind), category: str(r.category) as ShieldCategory, ciphertext: str(r.ciphertext) }));
  }

  forget(projectId: string, n?: number): number {
    return n === undefined
      ? this.db.run('DELETE FROM shield_values WHERE project_id = $p', { p: projectId }).changes
      : this.db.run('DELETE FROM shield_values WHERE project_id = $p AND n = $n', { p: projectId, n }).changes;
  }
}
