import { spawn } from 'node:child_process';
import { openSync, closeSync } from 'node:fs';
import { rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DaemonClient, ensureDataDir, isPidAlive, readDaemonInfo, removeDaemonInfo, type RuntimePaths } from '@tokenmind/core';

const DAEMON_MAIN = fileURLToPath(new URL('../../daemon/src/main.ts', import.meta.url));
const MAX_LOG_BYTES = 5 * 1024 * 1024;

export interface DaemonState {
  running: boolean;
  pid: number | null;
  url: string | null;
  version: string | null;
  detail: string;
}

export async function daemonState(paths: RuntimePaths): Promise<DaemonState> {
  const info = await readDaemonInfo(paths);
  if (!info) return { running: false, pid: null, url: null, version: null, detail: 'not running' };
  if (!isPidAlive(info.pid)) return { running: false, pid: info.pid, url: null, version: null, detail: `stale record (pid ${info.pid} not running)` };
  const client = await DaemonClient.fromPaths(paths);
  try {
    const r = await client!.request<{ service?: string; version?: string }>('GET', '/api/v1/health', { auth: false });
    if (r.ok && r.body.service === 'tokenmind-daemon') {
      return { running: true, pid: info.pid, url: client!.baseUrl, version: r.body.version ?? null, detail: 'healthy' };
    }
    return { running: false, pid: info.pid, url: client!.baseUrl, version: null, detail: `unexpected response HTTP ${r.status}` };
  } catch (err) {
    return { running: false, pid: info.pid, url: client!.baseUrl, version: null, detail: `no response (${(err as Error).message})` };
  }
}

async function rotateLog(file: string): Promise<void> {
  try {
    if ((await stat(file)).size > MAX_LOG_BYTES) await rename(file, `${file}.1`);
  } catch {
    // no log yet
  }
}

/** Start the daemon detached, idempotently. Resolves once it answers health checks. */
export async function startDaemon(paths: RuntimePaths, timeoutMs = 8000, env: NodeJS.ProcessEnv = process.env): Promise<DaemonState> {
  const current = await daemonState(paths);
  if (current.running) return { ...current, detail: 'already running' };
  if (current.pid !== null) await removeDaemonInfo(paths, current.pid);

  await ensureDataDir(paths);
  const logFile = path.join(paths.logsDir, 'daemon.log');
  await rotateLog(logFile);
  const fd = openSync(logFile, 'a', 0o600);
  try {
    const child = spawn(process.execPath, [DAEMON_MAIN], { detached: true, stdio: ['ignore', fd, fd], env, windowsHide: true });
    child.unref();
  } finally {
    closeSync(fd);
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    const s = await daemonState(paths);
    if (s.running) return { ...s, detail: 'started' };
  }
  return { running: false, pid: null, url: null, version: null, detail: `did not become healthy within ${timeoutMs} ms; see ${logFile}` };
}

/**
 * Stop the daemon. The pid is only signalled after the authenticated status endpoint confirms it is
 * the TokenMind daemon, so a reused pid of another program is never killed.
 */
export async function stopDaemon(paths: RuntimePaths, timeoutMs = 5000): Promise<{ stopped: boolean; detail: string }> {
  const info = await readDaemonInfo(paths);
  if (!info) return { stopped: false, detail: 'not running' };
  if (!isPidAlive(info.pid)) {
    await removeDaemonInfo(paths, info.pid);
    return { stopped: false, detail: 'stale record removed' };
  }
  const client = await DaemonClient.fromPaths(paths);
  const r = await client!.request<{ daemon?: { pid?: number } }>('GET', '/api/v1/status').catch(() => null);
  if (!r?.ok || r.body.daemon?.pid !== info.pid) {
    return { stopped: false, detail: `pid ${info.pid} did not confirm it is the TokenMind daemon; not signalled` };
  }
  process.kill(info.pid, 'SIGTERM');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(info.pid)) return { stopped: true, detail: `stopped pid ${info.pid}` };
    await new Promise((res) => setTimeout(res, 100));
  }
  return { stopped: false, detail: `pid ${info.pid} still running after ${timeoutMs} ms` };
}
