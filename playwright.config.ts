import { defineConfig, devices } from '@playwright/test';

/**
 * Dashboard E2E. Runs the real CLI, daemon and built dashboard against a throwaway demo data
 * directory (see tests/e2e/global-setup.ts). Uses the locally installed Chrome; nothing is downloaded.
 * No test calls Claude or a model.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  globalSetup: './tests/e2e/global-setup.ts',
  globalTeardown: './tests/e2e/global-teardown.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    channel: process.env.TOKENMIND_E2E_CHANNEL ?? 'chrome',
    viewport: { width: 1366, height: 860 },
    trace: 'retain-on-failure',
  },
  outputDir: 'test-results',
});
