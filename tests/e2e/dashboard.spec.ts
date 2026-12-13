/// <reference lib="dom" />
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { api, daemon, E2E_HOME, signInUrl } from './env.ts';

const ROUTES = ['overview', 'projects', 'sessions', 'memory', 'tasks', 'activity', 'models', 'analytics', 'integrations', 'settings'] as const;

/** Sign in through the one-time link and fail the test on any console error or CSP violation. */
async function open(page: Page, route = 'overview'): Promise<string[]> {
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(await signInUrl());
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
  if (route !== 'overview') await page.goto(`${daemon().baseUrl}/#/${route}`);
  return problems;
}

test.describe('sign-in', () => {
  test('a page without a code shows the sign-in screen, not data', async ({ page }) => {
    await page.goto(daemon().baseUrl);
    await expect(page.getByText('Sign in to the TokenMind dashboard')).toBeVisible();
    await expect(page.getByText('tokenmind dashboard', { exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  });

  test('a sign-in link works once and leaves no code in the address bar', async ({ page, browser }) => {
    const url = await signInUrl();
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
    expect(page.url()).not.toContain('auth=');
    const other = await browser.newContext();
    const p2 = await other.newPage();
    await p2.goto(url);
    await expect(p2.getByText(/expired or was already used/)).toBeVisible();
    await other.close();
  });
});

test('every screen renders without console errors or CSP violations', async ({ page }) => {
  const problems = await open(page);
  for (const r of ROUTES) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${r}$`, 'i') }).click();
    await expect(page).toHaveURL(new RegExp(`#/${r}$`));
    await expect(page.locator('main h1')).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Something went wrong' })).toHaveCount(0);
  }
  expect(problems).toEqual([]);
});

test('overview shows real demo state, labeled as demo, with the demo status-line sample', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('note')).toContainText('Demo mode');
  await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible();
  await expect(page.getByText('demo-standard-model').first()).toBeVisible();
  await expect(page.getByRole('img', { name: /Context occupancy 42%/ })).toBeVisible();
  await expect(page.getByText('Reported by the Claude Code status line.', { exact: false })).toBeVisible();
  // A real checkpoint of the demo's live session, built from its events (no model call).
  await page.getByRole('button', { name: 'Checkpoint now' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Checkpoint \w+ saved \(~\d+ tokens of continuation\)\.$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Request handoff' })).toBeEnabled();

  // Tasks lists it; Inspect shows the verified checkpoint and the exact packet a fresh session gets.
  await page.getByRole('link', { name: 'Tasks' }).click();
  await page.getByRole('button', { name: /^Inspect checkpoint / }).first().click();
  await expect(page.getByText('checksum verified')).toBeVisible();
  await expect(page.locator('pre').filter({ hasText: /^<tokenmind-continuation kind="handoff"/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy' })).toBeEnabled();
});

test('live updates: a new hook event appears without a reload', async ({ page }) => {
  await open(page, 'activity');
  const sessionId = `e2e-${randomUUID()}`;
  const cwd = path.join(E2E_HOME, 'demo', 'sample-project');
  const r = await api('POST', '/api/v1/events', {
    eventId: randomUUID(),
    source: 'claude-code-hook',
    hookEventName: 'PostToolUse',
    occurredAt: new Date().toISOString(),
    payload: { session_id: sessionId, cwd, hook_event_name: 'PostToolUse', tool_name: 'Grep', tool_input: { pattern: 'live-update-marker' } },
  });
  expect(r.status).toBe(201);
  await expect(page.getByText('Tool · Grep · live-update-marker')).toBeVisible({ timeout: 5000 });
});

test('projects: attach, rename, export, detach, re-attach and delete with confirmation', async ({ page }) => {
  const dir = path.join(E2E_HOME, `attach-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  await open(page, 'projects');
  await page.getByRole('button', { name: 'Attach project' }).click();
  await page.getByLabel('Folder path').fill(dir);
  await page.getByLabel('Display name (optional)').fill('E2E Project');
  await page.getByRole('button', { name: 'Attach', exact: true }).click();
  const drawer = page.getByRole('complementary');
  await expect(drawer.getByRole('heading', { name: 'E2E Project' })).toBeVisible();

  await drawer.getByRole('button', { name: 'Rename' }).click();
  await drawer.getByLabel('Display name').fill('E2E Renamed');
  await drawer.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('table', { name: 'Projects' }).getByRole('button', { name: 'E2E Renamed' })).toBeVisible();

  const download = page.waitForEvent('download');
  await drawer.getByRole('button', { name: 'Export' }).click();
  expect((await download).suggestedFilename()).toBe('tokenmind-E2E-Renamed.json');

  await drawer.getByRole('button', { name: 'Detach' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Detach' }).click();
  await expect(drawer.getByRole('button', { name: 'Re-attach' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Re-attach' }).click();
  await expect(drawer.getByRole('button', { name: 'Detach' })).toBeVisible();

  await drawer.getByRole('button', { name: 'Delete data' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(dialog).toBeVisible(); // typed confirmation still required
  await dialog.getByLabel(/Type E2E Renamed to confirm/).fill('E2E Renamed');
  await dialog.getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('table', { name: 'Projects' }).getByRole('button', { name: 'E2E Renamed' })).toHaveCount(0);
  const projects = await api<{ projects: Array<{ displayName: string }> }>('GET', '/api/v1/projects');
  expect(projects.body.projects.map((p) => p.displayName)).not.toContain('E2E Renamed');
});

test('memory: add, search with budget preview, edit, pin, invalidate and delete', async ({ page }) => {
  await open(page, 'memory');
  await page.getByRole('button', { name: 'Add memory' }).click();
  await page.getByLabel('Summary').fill('E2E: refresh tokens rotate daily');
  await page.getByRole('dialog').getByRole('button', { name: 'Add' }).click();
  const table = page.getByRole('table', { name: 'Memory records' });
  await expect(table.getByRole('button', { name: 'E2E: refresh tokens rotate daily' })).toBeVisible();

  await page.getByPlaceholder(/Search memory/).fill('refresh tokens');
  await expect(page.getByText(/Injection preview: 1 of 1 results fit the startup budget of 1500 tokens/)).toBeVisible();
  await expect(page.getByText('estimated').first()).toBeVisible();
  await page.getByPlaceholder(/Search memory/).fill('');

  await table.getByRole('button', { name: 'E2E: refresh tokens rotate daily' }).click();
  const drawer = page.getByRole('complementary');
  await drawer.getByRole('button', { name: 'Edit' }).click();
  await drawer.getByLabel('Summary').fill('E2E: refresh tokens rotate every 24h');
  await drawer.getByRole('button', { name: 'Save' }).click();
  await expect(drawer.getByText('E2E: refresh tokens rotate every 24h')).toBeVisible();
  await drawer.getByRole('button', { name: 'Pin' }).click();
  await expect(drawer.getByRole('button', { name: 'Unpin' })).toBeVisible();
  await drawer.getByRole('button', { name: 'Invalidate' }).click();
  await expect(drawer.getByRole('button', { name: 'Restore' })).toBeVisible();
  await expect(table.getByRole('button', { name: /refresh tokens rotate every 24h/ })).toHaveCount(0); // filter is Active

  await drawer.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete permanently' }).click();
  await expect(drawer).toHaveCount(0);
});

test('settings: 70/80 validation, persisted save, reset to global', async ({ page }) => {
  await open(page, 'settings');
  const prepare = page.getByLabel('Prepare threshold (%)');
  const handoff = page.getByLabel('Handoff threshold (%)');
  await expect(prepare).toHaveValue('70');
  await expect(handoff).toHaveValue('80');

  await prepare.fill('85');
  await expect(page.getByText('Must be lower than the handoff threshold')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeDisabled();

  await prepare.fill('65');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(page.getByText(/This project overrides: prepareThreshold/)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Prepare threshold (%)')).toHaveValue('65');

  await page.getByRole('button', { name: 'Reset to global' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByLabel('Prepare threshold (%)')).toHaveValue('70');
});

test('keyboard: skip link, sidebar navigation and Escape closes the drawer', async ({ page }) => {
  await open(page);
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Overview' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/projects$/);

  await page.getByRole('table', { name: 'Projects' }).getByRole('button').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary')).toHaveCount(0);
});

test('responsive: no horizontal overflow on a phone, and the menu opens and closes', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await open(page);
  for (const r of ROUTES) {
    await page.goto(`${daemon().baseUrl}/#/${r}`);
    await expect(page.locator('main h1')).toBeVisible();
    const overflow = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      return [...document.querySelectorAll('main *')]
        .filter((e) => e.getBoundingClientRect().right > vw + 1 && !e.closest('.overflow-x-auto'))
        .map((e) => `${e.tagName}.${String(e.className).slice(0, 60)} "${(e.textContent ?? '').slice(0, 40)}"`);
    });
    expect(overflow, `overflow on ${r}`).toEqual([]);
  }
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).not.toBeInViewport();
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(nav).toBeInViewport();
  await nav.getByRole('link', { name: 'Memory' }).click();
  await expect(page).toHaveURL(/#\/memory$/);
  await expect(nav).not.toBeInViewport();
});

test('theme toggle switches between light and dark', async ({ page }) => {
  await open(page);
  const toggle = page.getByRole('button', { name: /^Theme:/ });
  await toggle.click(); // system -> light
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await toggle.click(); // light -> dark
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('disconnected state is shown when the daemon cannot be reached', async ({ page }) => {
  await open(page);
  await page.route('**/api/v1/**', (r) => r.abort());
  await page.getByRole('link', { name: 'Tasks' }).click();
  await expect(page.getByText('Daemon not reachable').first()).toBeVisible();
  await expect(page.getByText('tokenmind daemon start').first()).toBeVisible();
});
