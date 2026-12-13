import {
  acquireLock,
  ensureAuthToken,
  ensureDataDir,
  removeDaemonInfo,
  runtimePaths,
  TOKENMIND_VERSION,
  writeDaemonInfo,
  writeInstallInfo,
} from '@tokenmind/core';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO_MARKER } from '@tokenmind/core';
import { Store } from '@tokenmind/storage';
import { buildServer } from './server.ts';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 47821;

async function main(): Promise<void> {
  const paths = runtimePaths();
  await ensureDataDir(paths);
  const release = await acquireLock(paths.lockPath);
  if (!release) {
    console.error('TokenMind daemon is already running (lock held). Use `tokenmind daemon status`.');
    process.exit(0);
  }

  const port = Number(process.env.TOKENMIND_PORT ?? DEFAULT_PORT);
  const token = await ensureAuthToken(paths);
  const store = Store.open(paths.dbPath);
  const allowedOrigins = (process.env.TOKENMIND_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const { app } = await buildServer({
    store,
    token,
    paths,
    demo: existsSync(path.join(paths.dataDir, DEMO_MARKER)),
    dashboardDir: process.env.TOKENMIND_DASHBOARD_DIR ?? fileURLToPath(new URL('../../dashboard/dist', import.meta.url)),
    allowedOrigins,
    logger: {
      level: process.env.TOKENMIND_LOG_LEVEL ?? 'info',
      redact: ['req.headers.authorization'],
      serializers: { req: (req: { method: string; url: string; id: string }) => ({ id: req.id, method: req.method, url: req.url.split('?')[0] }) },
    },
  });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    try {
      await app.close();
    } finally {
      store.close();
      await removeDaemonInfo(paths, process.pid);
      await release();
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await app.listen({ host: HOST, port });
  } catch (err) {
    app.log.error({ err }, 'failed to listen');
    store.close();
    await release();
    process.exit(1);
  }
  const address = app.server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const cliPath = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
  await writeDaemonInfo(paths, { pid: process.pid, host: HOST, port: actualPort, startedAt: new Date().toISOString(), version: TOKENMIND_VERSION, cliPath });
  await writeInstallInfo(paths, { nodePath: process.execPath, daemonMain: fileURLToPath(import.meta.url), cliPath, version: TOKENMIND_VERSION, updatedAt: new Date().toISOString() }).catch((err: unknown) =>
    app.log.warn({ err }, 'could not write install.json; the plugin cannot start the daemon by itself'),
  );
  app.log.info({ host: HOST, port: actualPort, dataDir: paths.dataDir }, 'TokenMind daemon listening');
}

void main();
