import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';

/** Dev only: proxy /api to the running daemon found in the data directory. */
function daemonTarget(): string {
  if (process.env.TOKENMIND_DAEMON_URL) return process.env.TOKENMIND_DAEMON_URL;
  const home = process.env.TOKENMIND_HOME ?? path.join(os.homedir(), 'Library', 'Application Support', 'TokenMind');
  try {
    const info = JSON.parse(readFileSync(path.join(home, 'daemon.json'), 'utf8')) as { host: string; port: number };
    return `http://${info.host}:${info.port}`;
  } catch {
    return 'http://127.0.0.1:47821';
  }
}

export default defineConfig(({ command }) => {
  const target = command === 'serve' ? daemonTarget() : '';
  // The daemon only accepts same-origin browser writes, so the dev proxy presents the daemon's own origin.
  const proxy: ProxyOptions = {
    target,
    changeOrigin: true,
    ws: true,
    configure: (p) => {
      p.on('proxyReq', (req) => {
        if (req.getHeader('origin')) req.setHeader('origin', target);
      });
      p.on('proxyReqWs', (req) => req.setHeader('origin', target));
    },
  };
  return {
    plugins: [react(), tailwindcss()],
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': proxy } },
    build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false }, chunkSizeWarningLimit: 800 },
  };
});
