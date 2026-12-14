import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Db, LATEST_SCHEMA_VERSION, migrate, MIGRATIONS, Store } from '../src/index.ts';

describe('migrations', () => {
  it('version 3 keeps existing usage samples and accepts context reported by Claude Code', () => {
    const db = new Db(':memory:');
    migrate(db, MIGRATIONS.filter((m) => m.version <= 2));
    db.run(`INSERT INTO projects (id, display_name, root_path, is_git, created_at, updated_at) VALUES ('p', 'p', '/w', 1, 't', 't')`);
    db.run(`INSERT INTO usage_samples (id, project_id, source, quality, occupancy_percent, sampled_at, fingerprint) VALUES ('u1', 'p', 'statusline', 'measured', 41.5, '2026-12-13T10:00:00Z', 'f')`);
    expect(() => db.run(`INSERT INTO usage_samples (id, project_id, source, quality, sampled_at) VALUES ('u2', 'p', 'claude_code', 'measured', 't')`)).toThrow();
    expect(migrate(db)).toEqual([3, 4]);
    expect(db.get('SELECT source, occupancy_percent, fingerprint FROM usage_samples WHERE id = $id', { id: 'u1' })).toEqual({ source: 'statusline', occupancy_percent: 41.5, fingerprint: 'f' });
    db.run(`INSERT INTO usage_samples (id, project_id, source, quality, sampled_at) VALUES ('u2', 'p', 'claude_code', 'measured', 't')`);
    expect(db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'usage_samples' ORDER BY name").map((r) => r.name)).toEqual(
      expect.arrayContaining(['idx_usage_project', 'idx_usage_session']),
    );
    db.close();
  });

  it('creates every table from the spec on a fresh database', () => {
    const store = Store.open(':memory:');
    const tables = store.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type IN ('table') ORDER BY name").map((r) => r.name);
    for (const t of [
      'projects', 'logical_conversations', 'physical_sessions', 'tasks', 'checkpoints', 'memory_records', 'memory_sources',
      'attachments', 'events', 'usage_samples', 'injections', 'model_registry', 'routing_decisions', 'health_checks',
      'anomalies', 'decisions', 'validation_runs', 'settings', 'handoff_jobs', 'workspace_leases', 'memory_fts',
    ]) {
      expect(tables).toContain(t);
    }
    expect(store.schemaVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect(store.integrityCheck()).toBe('ok');
    store.close();
  });

  it('is idempotent', () => {
    const db = new Db(':memory:');
    expect(migrate(db)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(migrate(db)).toEqual([]);
    db.close();
  });

  it('refuses a database from a newer build', () => {
    const db = new Db(':memory:');
    migrate(db);
    db.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'future', 'x')");
    expect(() => migrate(db)).toThrow(/newer than this TokenMind build/);
    db.close();
  });

  it('rolls back a failing migration', () => {
    const db = new Db(':memory:');
    migrate(db);
    expect(() => migrate(db, [{ version: LATEST_SCHEMA_VERSION + 1, name: 'bad', sql: 'CREATE TABLE ok_table (x); THIS IS NOT SQL;' }])).toThrow();
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'ok_table'")).toBeUndefined();
    db.close();
  });

  it('uses WAL and foreign keys on a file database', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-db-'));
    const store = Store.open(path.join(dir, 'x.sqlite'));
    expect(store.journalMode()).toBe('wal');
    expect(store.db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')?.foreign_keys).toBe(1);
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('upgrades a version 1 database in place, keeping its rows', () => {
    const db = new Db(':memory:');
    migrate(db, MIGRATIONS.slice(0, 1));
    db.run("INSERT INTO projects (id, display_name, root_path, is_git, status, created_at, updated_at) VALUES ('p1', 'P', '/p', 0, 'attached', 'x', 'x')");
    expect(migrate(db)).toEqual(MIGRATIONS.slice(1).map((m) => m.version));
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM projects')?.n).toBe(1);
    expect(db.all('PRAGMA table_info(usage_samples)').map((c) => c.name)).toContain('reported_percent');
    db.close();
  });
});
