// @ts-check
/**
 * Shared, dependency-free helpers for the plugin's hook client, status line and MCP server.
 * Everything here must stay fast (no imports beyond node:*), must never throw to the caller
 * in a way that blocks Claude Code, and must never print to stdout except where the caller decides.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/** Same rules as packages/core resolveDataDir (kept in sync by a unit test). */
export function resolveDataDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.TOKENMIND_HOME) return path.resolve(env.TOKENMIND_HOME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'TokenMind');
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'TokenMind');
  return path.join(env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), 'tokenmind');
}

/**
 * Where and how to reach the daemon. Returns null when it has never been started or the files
 * are unreadable. Reading two small files is a few hundred microseconds.
 * @returns {{ baseUrl: string, token: string } | null}
 */
export function daemonTarget(dataDir = resolveDataDir()) {
  try {
    const info = JSON.parse(readFileSync(path.join(dataDir, 'daemon.json'), 'utf8'));
    const token = readFileSync(path.join(dataDir, 'auth-token'), 'utf8').trim();
    if (typeof info.port !== 'number' || info.host !== '127.0.0.1' || !/^[a-f0-9]{64}$/.test(token)) return null;
    return { baseUrl: `http://127.0.0.1:${info.port}`, token };
  } catch {
    return null;
  }
}

/**
 * Call the daemon with a hard timeout. Never throws: failures come back as { ok: false }.
 * Uses node:http rather than fetch: loading fetch (undici) costs tens of milliseconds per hook.
 * @param {string} method
 * @param {string} urlPath
 * @param {{ body?: unknown, timeoutMs?: number, target?: { baseUrl: string, token: string } | null }} [opts]
 * @returns {Promise<{ ok: boolean, status: number, body: any, error?: string }>}
 */
export function callDaemon(method, urlPath, opts = {}) {
  const target = opts.target === undefined ? daemonTarget() : opts.target;
  if (!target) return Promise.resolve({ ok: false, status: 0, body: null, error: 'daemon_not_configured' });
  const payload = opts.body === undefined ? null : Buffer.from(JSON.stringify(opts.body));
  const url = new URL(urlPath, target.baseUrl);
  return new Promise((resolve) => {
    let done = false;
    /** @param {{ ok: boolean, status: number, body: any, error?: string }} r */
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        agent: false,
        headers: {
          authorization: `Bearer ${target.token}`,
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
        },
      },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body;
          try {
            body = text ? JSON.parse(text) : null;
          } catch {
            body = null;
          }
          const status = res.statusCode ?? 0;
          finish({ ok: status >= 200 && status < 300, status, body });
        });
        res.on('error', () => finish({ ok: false, status: 0, body: null, error: 'unreachable' }));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish({ ok: false, status: 0, body: null, error: 'timeout' });
    }, opts.timeoutMs ?? 1000);
    req.on('error', () => finish({ ok: false, status: 0, body: null, error: 'unreachable' }));
    if (payload) req.write(payload);
    req.end();
  });
}

/** Read all of stdin as text, with a size cap so a huge payload can't stall us. */
export async function readStdin(maxBytes = 4 * 1024 * 1024) {
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxBytes) break;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Milliseconds since this process started (includes Node startup). */
export function processElapsedMs() {
  return Math.round(process.uptime() * 1000);
}

export const newEventId = () => randomUUID();

/** Seconds between two automatic start attempts, so a broken install is not retried on every hook. */
export const AUTOSTART_COOLDOWN_MS = 30_000;

/**
 * Start the TokenMind daemon in the background when it is not running. Never waits for it and never
 * throws. It uses install.json, which the daemon writes at every start, so it works only after the
 * daemon was started once by hand. Set TOKENMIND_AUTOSTART=0 to turn it off. A second daemon is
 * harmless: it finds the lock held and exits.
 * @param {string} dataDir
 * @param {NodeJS.ProcessEnv} [env]
 * @param {number} [now]
 * @returns {{ started: boolean, reason: string }}
 */
export function startDaemonDetached(dataDir, env = process.env, now = Date.now()) {
  if (env.TOKENMIND_AUTOSTART === '0') return { started: false, reason: 'disabled' };
  const found = recordedInstall(dataDir) ?? installedPackage(env);
  if (!found) return { started: false, reason: 'not_installed' };
  const { nodePath, daemonMain } = found;
  const marker = path.join(dataDir, 'autostart.at');
  try {
    if (now - statSync(marker).mtimeMs < AUTOSTART_COOLDOWN_MS) return { started: false, reason: 'cooldown' };
  } catch {
    // never attempted
  }
  try {
    writeFileSync(marker, new Date(now).toISOString(), { mode: 0o600 });
    const logs = path.join(dataDir, 'logs');
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    const fd = openSync(path.join(logs, 'daemon.log'), 'a', 0o600);
    try {
      const child = spawn(nodePath, [daemonMain], { detached: true, stdio: ['ignore', fd, fd], env, windowsHide: true });
      child.on('error', () => {});
      child.unref();
    } finally {
      closeSync(fd);
    }
    return { started: true, reason: 'started' };
  } catch {
    return { started: false, reason: 'spawn_failed' };
  }
}

/**
 * The daemon a previous start recorded in install.json (a source checkout or the npm package),
 * or null when there is none or it no longer points at a TokenMind daemon.
 * @param {string} dataDir
 * @returns {{ nodePath: string, daemonMain: string } | null}
 */
function recordedInstall(dataDir) {
  try {
    const info = JSON.parse(readFileSync(path.join(dataDir, 'install.json'), 'utf8'));
    const { nodePath, daemonMain } = info ?? {};
    if (typeof nodePath !== 'string' || typeof daemonMain !== 'string' || !path.isAbsolute(nodePath) || !path.isAbsolute(daemonMain)) return null;
    if (!isDaemonEntry(daemonMain) || !existsSync(nodePath)) return null;
    return { nodePath, daemonMain };
  } catch {
    return null;
  }
}

/**
 * The npm package `tokenmind` installed globally: its `tokenmind` command on PATH links to
 * `<package>/bin/tokenmind.mjs`. Only files are looked at; nothing is run.
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ nodePath: string, daemonMain: string } | null}
 */
export function installedPackage(env = process.env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const bin = path.join(dir, 'tokenmind');
    if (!existsSync(bin)) continue;
    try {
      const real = realpathSync(bin);
      const pkg = path.dirname(path.dirname(real));
      const daemonMain = path.join(pkg, 'lib', 'daemon.mjs');
      if (path.basename(real) === 'tokenmind.mjs' && isDaemonEntry(daemonMain)) return { nodePath: process.execPath, daemonMain };
    } catch {
      // unreadable link: keep looking
    }
  }
  return null;
}

/**
 * True for a TokenMind daemon entry: `apps/daemon/src/main.ts` in a checkout, or `lib/daemon.mjs`
 * in the npm package `tokenmind`.
 * @param {string} file
 */
function isDaemonEntry(file) {
  if (!existsSync(file)) return false;
  if (path.basename(file) === 'main.ts') return path.basename(path.dirname(path.dirname(file))) === 'daemon';
  if (path.basename(file) !== 'daemon.mjs' || path.basename(path.dirname(file)) !== 'lib') return false;
  try {
    return JSON.parse(readFileSync(path.join(path.dirname(path.dirname(file)), 'package.json'), 'utf8')).name === 'tokenmind';
  } catch {
    return false;
  }
}
