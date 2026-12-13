/**
 * Regenerate the README screenshots from demo data: `pnpm docs:screenshots`.
 * Uses a throwaway data folder and your installed Chrome. Never touches real data.
 * Doctor reads your `claude` CLI (read-only); a missing settings file stands in for ~/.claude/settings.json.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'apps/cli/src/main.ts');
const OUT = path.join(ROOT, 'docs/images');
const HOME = path.join(os.tmpdir(), 'tokenmind-screenshots');
const env = { ...process.env, TOKENMIND_HOME: HOME, TOKENMIND_CLAUDE_SETTINGS: path.join(HOME, 'no-settings.json') };
const SCREENS = ['overview', 'projects', 'sessions', 'memory', 'tasks', 'activity', 'models', 'analytics', 'integrations', 'settings'];

rmSync(HOME, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
execFileSync(process.execPath, [CLI, 'demo', 'start'], { env, stdio: 'inherit' });
const demoDir = path.join(HOME, 'demo');
const info = JSON.parse(readFileSync(path.join(demoDir, 'daemon.json'), 'utf8')) as { host: string; port: number };
const base = `http://${info.host}:${info.port}`;
const token = readFileSync(path.join(demoDir, 'auth-token'), 'utf8').trim();
const api = (method: string, url: string) => fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${token}` } }).then((r) => r.json() as Promise<Record<string, string>>);

const browser = await chromium.launch({ channel: process.env.TOKENMIND_E2E_CHANNEL ?? 'chrome' });
try {
  await api('POST', '/api/v1/integration/diagnostics');
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const { code } = await api('POST', '/api/v1/auth/bootstrap');
  await page.goto(`${base}/#auth=${encodeURIComponent(code!)}`);
  await page.waitForURL(/#\/overview/);
  for (const screen of SCREENS) {
    await page.goto(`${base}/#/${screen}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, `${screen}.png`) });
    console.log(`docs/images/${screen}.png`);
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${base}/#/overview`);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'overview-dark.png') });
  console.log('docs/images/overview-dark.png');
} finally {
  await browser.close();
  execFileSync(process.execPath, [CLI, 'demo', 'stop'], { env, stdio: 'inherit' });
  rmSync(HOME, { recursive: true, force: true });
}
