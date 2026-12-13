import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface RuntimePaths {
  dataDir: string;
  dbPath: string;
  tokenPath: string;
  daemonInfoPath: string;
  /** Where this TokenMind checkout lives; kept when the daemon stops, so the plugin can start it again. */
  installInfoPath: string;
  lockPath: string;
  logsDir: string;
}

/** Data directory: TOKENMIND_HOME, else the platform's per-user application data folder. */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  if (env.TOKENMIND_HOME) return path.resolve(env.TOKENMIND_HOME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'TokenMind');
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'TokenMind');
  return path.join(env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), 'tokenmind');
}

export function runtimePaths(dataDir = resolveDataDir()): RuntimePaths {
  return {
    dataDir,
    dbPath: path.join(dataDir, 'tokenmind.sqlite'),
    tokenPath: path.join(dataDir, 'auth-token'),
    daemonInfoPath: path.join(dataDir, 'daemon.json'),
    installInfoPath: path.join(dataDir, 'install.json'),
    lockPath: path.join(dataDir, 'daemon.lock'),
    logsDir: path.join(dataDir, 'logs'),
  };
}

export async function ensureDataDir(paths: RuntimePaths): Promise<void> {
  await mkdir(paths.dataDir, { recursive: true, mode: 0o700 });
  await mkdir(paths.logsDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(paths.dataDir, 0o700);
}

const TOKEN_RE = /^[a-f0-9]{64}$/;

/** Local API token, created once with owner-only permissions. Never logged or put in URLs. */
export async function ensureAuthToken(paths: RuntimePaths): Promise<string> {
  const existing = await readAuthToken(paths);
  if (existing) return existing;
  const token = randomBytes(32).toString('hex');
  try {
    await writeFile(paths.tokenPath, token, { mode: 0o600, flag: 'wx' });
    return token;
  } catch (err) {
    // Another process created it first.
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      const raced = await readAuthToken(paths);
      if (raced) return raced;
    }
    throw err;
  }
}

export async function readAuthToken(paths: RuntimePaths): Promise<string | null> {
  try {
    const token = (await readFile(paths.tokenPath, 'utf8')).trim();
    return TOKEN_RE.test(token) ? token : null;
  } catch {
    return null;
  }
}

/** True when the file can be read by group or others (POSIX only). */
export async function isGroupOrWorldReadable(file: string): Promise<boolean> {
  if (process.platform === 'win32') return false;
  const st = await stat(file);
  return (st.mode & 0o077) !== 0;
}

export interface DaemonInfo {
  pid: number;
  host: string;
  port: number;
  startedAt: string;
  version: string;
  /** The TokenMind CLI entry point, so the plugin's `tokenmind` wrapper can find it. */
  cliPath?: string;
}

export async function writeDaemonInfo(paths: RuntimePaths, info: DaemonInfo): Promise<void> {
  const tmp = `${paths.daemonInfoPath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  await rename(tmp, paths.daemonInfoPath);
}

export async function readDaemonInfo(paths: RuntimePaths): Promise<DaemonInfo | null> {
  try {
    const raw = JSON.parse(await readFile(paths.daemonInfoPath, 'utf8')) as Partial<DaemonInfo>;
    if (typeof raw.pid !== 'number' || typeof raw.port !== 'number' || typeof raw.host !== 'string') return null;
    return raw as DaemonInfo;
  } catch {
    return null;
  }
}

/** The TokenMind checkout the plugin starts the daemon from; written at every daemon start, never removed. */
export interface InstallInfo {
  nodePath: string;
  daemonMain: string;
  cliPath: string;
  version: string;
  updatedAt: string;
}

export async function writeInstallInfo(paths: RuntimePaths, info: InstallInfo): Promise<void> {
  const tmp = `${paths.installInfoPath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
  await rename(tmp, paths.installInfoPath);
}

export async function removeDaemonInfo(paths: RuntimePaths, pid?: number): Promise<void> {
  const info = await readDaemonInfo(paths);
  if (pid !== undefined && info && info.pid !== pid) return;
  await rm(paths.daemonInfoPath, { force: true });
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Exclusive lock file holding the owner's pid. A lock whose pid is dead is stale and replaced.
 * Returns a release function, or null when another live process holds the lock.
 */
export async function acquireLock(lockPath: string): Promise<(() => Promise<void>) | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(lockPath, String(process.pid), { flag: 'wx', mode: 0o600 });
      return async () => {
        const holder = await readFile(lockPath, 'utf8').catch(() => '');
        if (holder.trim() === String(process.pid)) await rm(lockPath, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const holder = Number((await readFile(lockPath, 'utf8').catch(() => '')).trim());
      if (Number.isInteger(holder) && holder > 0 && isPidAlive(holder)) return null;
      await rm(lockPath, { force: true });
    }
  }
  return null;
}

/** A data directory containing this file holds demo data only; the dashboard labels it on every screen. */
export const DEMO_MARKER = 'DEMO';

/** Demo data lives in its own directory beside, never inside, the real database. */
export function demoDataDir(realDataDir: string): string {
  return path.join(realDataDir, 'demo');
}

/** Claude Code user settings file. Read-only for TokenMind except through `tokenmind statusline install --yes`. */
export function claudeSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TOKENMIND_CLAUDE_SETTINGS) return env.TOKENMIND_CLAUDE_SETTINGS;
  return path.join(env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'settings.json');
}

/** The status line command TokenMind installs (a copy of the plugin script inside the data dir). */
export function statusLineCommand(paths: RuntimePaths): string {
  return `node "${path.join(paths.dataDir, 'bin', 'statusline.mjs')}"`;
}
