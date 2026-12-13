import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Where the service's own files are. Two layouts exist:
 *
 * - `source`: this repository, run with Node's TypeScript support (`apps/*`, `plugins/claude-code`);
 * - `package`: the published npm package `tokenmind`, where the daemon and CLI are bundled into
 *   `lib/daemon.mjs` and `lib/cli.mjs` beside `dashboard/` and `plugin-scripts/`.
 *
 * In the package this module is bundled into `lib/*.mjs`, so its own location tells which layout runs.
 */
export interface ServiceLayout {
  kind: 'source' | 'package';
  root: string;
  daemonMain: string;
  cliMain: string;
  dashboardDir: string;
  /** The plugin source folder; null in the package, which does not ship the plugin. */
  pluginDir: string | null;
  /** Where `statusline.mjs` and `lib.mjs` are copied from. */
  pluginScriptsDir: string;
}

export const PACKAGE_NAME = 'tokenmind';

export function serviceLayout(moduleUrl: string = import.meta.url): ServiceLayout {
  const here = path.dirname(fileURLToPath(moduleUrl));
  const pkgRoot = path.dirname(here);
  if (path.basename(here) === 'lib' && isTokenMindPackage(pkgRoot)) {
    return {
      kind: 'package',
      root: pkgRoot,
      daemonMain: path.join(pkgRoot, 'lib', 'daemon.mjs'),
      cliMain: path.join(pkgRoot, 'lib', 'cli.mjs'),
      dashboardDir: path.join(pkgRoot, 'dashboard'),
      pluginDir: null,
      pluginScriptsDir: path.join(pkgRoot, 'plugin-scripts'),
    };
  }
  // packages/core/src/layout.ts → repository root
  const root = path.resolve(here, '../../..');
  const pluginDir = path.join(root, 'plugins', 'claude-code');
  return {
    kind: 'source',
    root,
    daemonMain: path.join(root, 'apps', 'daemon', 'src', 'main.ts'),
    cliMain: path.join(root, 'apps', 'cli', 'src', 'main.ts'),
    dashboardDir: path.join(root, 'apps', 'dashboard', 'dist'),
    pluginDir,
    pluginScriptsDir: path.join(pluginDir, 'scripts'),
  };
}

function isTokenMindPackage(dir: string): boolean {
  const file = path.join(dir, 'package.json');
  if (!existsSync(file)) return false;
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown }).name === PACKAGE_NAME;
  } catch {
    return false;
  }
}
