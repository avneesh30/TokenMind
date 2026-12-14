import { ConversationsRepo } from './conversations.ts';
import { Db } from './db.ts';
import { CheckpointsRepo } from './checkpoints.ts';
import { EventsRepo } from './events.ts';
import { InjectionsRepo } from './injections.ts';
import { LeasesRepo } from './leases.ts';
import { MemoryRepo } from './memory.ts';
import { currentSchemaVersion, LATEST_SCHEMA_VERSION, migrate } from './migrations.ts';
import { ProjectsRepo } from './projects.ts';
import { QueriesRepo } from './queries.ts';
import { UsageRepo } from './usage.ts';
import { SessionsRepo } from './sessions.ts';
import { SettingsRepo } from './settings.ts';
import { ShieldRepo } from './shield.ts';

export class Store {
  readonly db: Db;
  readonly projects: ProjectsRepo;
  readonly conversations: ConversationsRepo;
  readonly sessions: SessionsRepo;
  readonly events: EventsRepo;
  readonly settings: SettingsRepo;
  readonly leases: LeasesRepo;
  readonly memory: MemoryRepo;
  readonly queries: QueriesRepo;
  readonly usage: UsageRepo;
  readonly injections: InjectionsRepo;
  readonly checkpoints: CheckpointsRepo;
  readonly shield: ShieldRepo;

  private constructor(db: Db) {
    this.db = db;
    this.projects = new ProjectsRepo(db);
    this.conversations = new ConversationsRepo(db);
    this.sessions = new SessionsRepo(db);
    this.events = new EventsRepo(db);
    this.settings = new SettingsRepo(db);
    this.leases = new LeasesRepo(db);
    this.memory = new MemoryRepo(db);
    this.queries = new QueriesRepo(db);
    this.usage = new UsageRepo(db);
    this.injections = new InjectionsRepo(db);
    this.checkpoints = new CheckpointsRepo(db);
    this.shield = new ShieldRepo(db);
  }

  /** Open (creating if needed) and migrate to the latest schema. */
  static open(path: string): Store {
    const db = new Db(path);
    try {
      migrate(db);
    } catch (err) {
      db.close();
      throw err;
    }
    return new Store(db);
  }

  schemaVersion(): number {
    return currentSchemaVersion(this.db);
  }

  static latestSchemaVersion(): number {
    return LATEST_SCHEMA_VERSION;
  }

  integrityCheck(): string {
    return String(this.db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check ?? 'unknown');
  }

  journalMode(): string {
    return String(this.db.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode ?? 'unknown');
  }

  /** FTS5 index consistency with the content table. Throws if the index is corrupt. */
  ftsIntegrityCheck(): void {
    this.db.exec("INSERT INTO memory_fts (memory_fts, rank) VALUES ('integrity-check', 1)");
  }

  /** Rebuild the full-text index from memory_records (all projects share one index; queries stay project-scoped). */
  rebuildFts(): void {
    this.db.exec("INSERT INTO memory_fts (memory_fts) VALUES ('rebuild')");
  }

  close(): void {
    this.db.close();
  }
}
