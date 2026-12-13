/**
 * Package the Claude Code plugin as a zip for the desktop app's "Upload plugin" (Plugins → Add).
 *
 *   pnpm plugin:pack            → dist/tokenmind-plugin-<version>.zip
 *
 * The zip holds what Claude Code loads: the manifest, hooks and UI module, scripts, agents, MCP
 * config and the README. Tests, the editor tsconfig and the API types Claude Code writes beside
 * the plugin stay out. The zip carries no data, tokens or paths of this machine.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins/claude-code');
const OUT_DIR = path.join(ROOT, 'dist');

/** Paths inside the plugin folder that are packed (anything else is left out). */
export const INCLUDE = ['.claude-plugin/plugin.json', '.claude-plugin/icon.png', '.mcp.json', 'LICENSE', 'README.md', 'agents', 'assets', 'hooks', 'scripts', 'types'];

async function files(rel: string): Promise<string[]> {
  const abs = path.join(PLUGIN, rel);
  if (!(await stat(abs)).isDirectory()) return [rel];
  const out: string[] = [];
  for (const e of await readdir(abs, { withFileTypes: true })) {
    if (e.name === '.DS_Store') continue;
    out.push(...(await files(path.join(rel, e.name))));
  }
  return out;
}

async function main(): Promise<void> {
  const manifest = JSON.parse(await readFile(path.join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8')) as { name: string; version: string };
  const list = (await Promise.all(INCLUDE.map(files))).flat().sort();
  const zip = path.join(OUT_DIR, `${manifest.name}-plugin-${manifest.version}.zip`);
  await mkdir(OUT_DIR, { recursive: true });
  await rm(zip, { force: true });
  // -X: no extra file attributes, -q: quiet. The file list is passed on stdin, so nothing else is packed.
  execFileSync('zip', ['-X', '-q', zip, '-@'], { cwd: PLUGIN, input: list.join('\n') });
  const size = (await stat(zip)).size;
  console.log(`${path.relative(ROOT, zip)} · ${list.length} files · ${(size / 1024).toFixed(1)} KB`);
  for (const f of list) console.log(`  ${f}`);
}

await main();
