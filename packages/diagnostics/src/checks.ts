import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { DaemonClient, execArgs, isGroupOrWorldReadable, isPidAlive, readAuthToken, readDaemonInfo, type RuntimePaths } from '@tokenmind/core';
import { currentSchemaVersion, Db, LATEST_SCHEMA_VERSION } from '@tokenmind/storage';

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface CheckOutcome {
  status: CheckStatus;
  message: string;
  fix?: string;
}

export interface CheckResult extends CheckOutcome {
  id: string;
  title: string;
  durationMs: number;
}

export interface DoctorContext {
  paths: RuntimePaths;
  claudeBinary?: string;
  minNodeMajor?: number;
  /** The plugin source folder, whose hooks.json is the expected manifest. */
  pluginDir?: string;
  claudeSettingsPath?: string;
}

export interface Check {
  id: string;
  title: string;
  run(ctx: DoctorContext, shared: Shared): Promise<CheckOutcome>;
}

interface StatusBody {
  daemon?: { pid?: number };
  events?: { lastEventAt?: string | null; byHook?: Record<string, number> };
  telemetry?: { contextOccupancy?: string; state?: string; percent?: number | null; sampledAt?: string | null; reason?: string };
}

/** Results reused across checks so the daemon is queried once. */
export class Shared {
  private clientP: Promise<DaemonClient | null> | null = null;
  private statusP: Promise<{ ok: boolean; status: number; body: StatusBody } | null> | null = null;
  private readonly ctx: DoctorContext;

  constructor(ctx: DoctorContext) {
    this.ctx = ctx;
  }

  client(): Promise<DaemonClient | null> {
    this.clientP ??= DaemonClient.fromPaths(this.ctx.paths);
    return this.clientP;
  }

  status(): Promise<{ ok: boolean; status: number; body: StatusBody } | null> {
    this.statusP ??= (async () => {
      const c = await this.client();
      if (!c) return null;
      try {
        return await c.request<StatusBody>('GET', '/api/v1/status');
      } catch {
        return null;
      }
    })();
    return this.statusP;
  }
}

const START = 'Run `tokenmind daemon start`.';

export const CHECKS: Check[] = [
  {
    id: 'runtime.node',
    title: 'Node.js runtime',
    async run(ctx) {
      const major = Number(process.versions.node.split('.')[0]);
      const min = ctx.minNodeMajor ?? 24;
      return major >= min
        ? { status: 'pass', message: `v${process.versions.node}` }
        : { status: 'fail', message: `v${process.versions.node} is older than the required v${min}`, fix: `Install Node.js ${min} or newer.` };
    },
  },
  {
    id: 'data.dir',
    title: 'Data directory',
    async run(ctx) {
      try {
        await access(ctx.paths.dataDir, constants.R_OK | constants.W_OK);
      } catch {
        return { status: 'warn', message: `Not created yet: ${ctx.paths.dataDir}`, fix: START };
      }
      const mode = (await stat(ctx.paths.dataDir)).mode & 0o777;
      if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
        return { status: 'warn', message: `${ctx.paths.dataDir} is accessible by other users (mode ${mode.toString(8)})`, fix: `chmod 700 "${ctx.paths.dataDir}"` };
      }
      return { status: 'pass', message: ctx.paths.dataDir };
    },
  },
  {
    id: 'auth.token',
    title: 'Local API token',
    async run(ctx) {
      const token = await readAuthToken(ctx.paths);
      if (!token) return { status: 'warn', message: 'No token yet; the daemon creates it on first start', fix: START };
      if (await isGroupOrWorldReadable(ctx.paths.tokenPath)) {
        return { status: 'fail', message: 'Token file is readable by other users', fix: `chmod 600 "${ctx.paths.tokenPath}"` };
      }
      return { status: 'pass', message: 'Present, owner-only permissions' };
    },
  },
  {
    id: 'storage.database',
    title: 'SQLite database',
    async run(ctx) {
      try {
        await access(ctx.paths.dbPath);
      } catch {
        return { status: 'warn', message: 'Database not created yet', fix: START };
      }
      let db: Db | null = null;
      try {
        db = new Db(ctx.paths.dbPath);
        const integrity = String(db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check);
        const journal = String(db.get<{ journal_mode: string }>('PRAGMA journal_mode')?.journal_mode);
        const version = currentSchemaVersion(db);
        if (integrity !== 'ok') return { status: 'fail', message: `Integrity check failed: ${integrity}`, fix: 'Restore from a backup or export, then delete the database file.' };
        if (version > LATEST_SCHEMA_VERSION) return { status: 'fail', message: `Schema v${version} is newer than this build (v${LATEST_SCHEMA_VERSION})`, fix: 'Update TokenMind.' };
        if (version < LATEST_SCHEMA_VERSION) return { status: 'warn', message: `Schema v${version}, latest is v${LATEST_SCHEMA_VERSION}`, fix: 'Run `tokenmind db migrate`.' };
        return { status: journal === 'wal' ? 'pass' : 'warn', message: `Schema v${version}, integrity ok, journal ${journal}`, ...(journal === 'wal' ? {} : { fix: 'Restart the daemon to enable WAL.' }) };
      } catch (err) {
        return { status: 'fail', message: `Cannot open database: ${(err as Error).message}`, fix: 'Check file permissions and disk space.' };
      } finally {
        db?.close();
      }
    },
  },
  {
    id: 'storage.fts5',
    title: 'SQLite FTS5 full-text search',
    async run() {
      const db = new DatabaseSync(':memory:');
      try {
        db.exec("CREATE VIRTUAL TABLE t USING fts5(x); INSERT INTO t VALUES ('checkpoint handoff');");
        const n = (db.prepare("SELECT COUNT(*) AS n FROM t WHERE t MATCH 'handoff'").get() as { n: number }).n;
        return n === 1 ? { status: 'pass', message: 'Available in the bundled SQLite' } : { status: 'fail', message: 'FTS5 query returned no rows' };
      } catch (err) {
        return { status: 'fail', message: `FTS5 unavailable: ${(err as Error).message}`, fix: 'Use a Node.js build with SQLite FTS5 enabled.' };
      } finally {
        db.close();
      }
    },
  },
  {
    id: 'daemon.process',
    title: 'Background service process',
    async run(ctx) {
      const info = await readDaemonInfo(ctx.paths);
      if (!info) return { status: 'fail', message: 'Not running (no daemon.json)', fix: START };
      if (!isPidAlive(info.pid)) return { status: 'fail', message: `Recorded pid ${info.pid} is not running (stale daemon.json)`, fix: START };
      return { status: 'pass', message: `pid ${info.pid}, ${info.host}:${info.port}` };
    },
  },
  {
    id: 'daemon.health',
    title: 'Background service health',
    async run(_ctx, shared) {
      const c = await shared.client();
      if (!c) return { status: 'fail', message: 'Not running', fix: START };
      if (!['127.0.0.1', '::1', 'localhost'].includes(c.info.host)) return { status: 'fail', message: `Bound to non-loopback host ${c.info.host}`, fix: 'Restart the daemon; it must bind to 127.0.0.1.' };
      try {
        const r = await c.request<{ service?: string; version?: string; uptimeMs?: number }>('GET', '/api/v1/health', { auth: false });
        if (!r.ok || r.body.service !== 'tokenmind-daemon') return { status: 'fail', message: `Unexpected response (HTTP ${r.status})`, fix: 'Another program may be using the port. Restart the daemon.' };
        return { status: 'pass', message: `v${r.body.version}, up ${Math.round((r.body.uptimeMs ?? 0) / 1000)}s, ${r.latencyMs} ms` };
      } catch (err) {
        return { status: 'fail', message: `No response: ${(err as Error).message}`, fix: START };
      }
    },
  },
  {
    id: 'daemon.auth',
    title: 'API authentication enforced',
    async run(_ctx, shared) {
      const c = await shared.client();
      if (!c) return { status: 'skip', message: 'Daemon not running' };
      try {
        const anon = await c.request('GET', '/api/v1/status', { auth: false });
        if (anon.status !== 401) return { status: 'fail', message: `Unauthenticated request returned HTTP ${anon.status}`, fix: 'Update TokenMind; the API must require the local token.' };
        const authed = await shared.status();
        if (!authed?.ok) return { status: 'fail', message: `Token rejected (HTTP ${authed?.status ?? 'none'})`, fix: 'Restart the daemon so it reloads the token file.' };
        return { status: 'pass', message: 'Token required; local token accepted' };
      } catch (err) {
        return { status: 'fail', message: (err as Error).message, fix: START };
      }
    },
  },
  {
    id: 'events.received',
    title: 'Hook events received',
    async run(_ctx, shared) {
      const s = await shared.status();
      if (!s?.ok) return { status: 'skip', message: 'Daemon not reachable' };
      const last = s.body.events?.lastEventAt;
      if (!last) return { status: 'warn', message: 'No events received yet', fix: 'Install the Claude Code plugin (Phase 4) and start a session.' };
      const counts = Object.entries(s.body.events?.byHook ?? {}).filter(([h]) => h !== 'unknown').map(([h, n]) => `${h} ${n}`).join(', ');
      const ageSec = Math.round((Date.now() - Date.parse(last)) / 1000);
      return { status: 'pass', message: `Last event ${ageSec}s ago${counts ? ` (${counts})` : ''}` };
    },
  },
  {
    id: 'claude.cli',
    title: 'Claude Code CLI',
    async run(ctx) {
      const r = await execArgs(ctx.claudeBinary ?? 'claude', ['--version'], { timeoutMs: 5000 });
      if (!r.ok) return { status: 'warn', message: 'claude not found on PATH', fix: 'Install Claude Code, or ignore if you only use the desktop app.' };
      return { status: 'pass', message: r.stdout.split('\n')[0] ?? r.stdout };
    },
  },
];
