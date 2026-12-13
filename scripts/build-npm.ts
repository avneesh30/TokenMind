/**
 * Build the npm package `tokenmind`: the TokenMind service (daemon, CLI, dashboard) as one install,
 * so the Claude Code plugin works without this repository.
 *
 *   pnpm npm:build        → dist/npm/tokenmind/  (then `npm pack` or `npm publish` from there)
 *
 * The daemon and the CLI are each bundled into one readable ES module (not minified) with every
 * dependency inside, so the package has no runtime dependencies and no install scripts.
 * Needs Node.js 24 or newer at run time (node:sqlite).
 */
import { cp, mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const at = (rel: string): string => path.join(ROOT, rel);
const OUT = at('dist/npm/tokenmind');
const REPO = 'https://github.com/avneesh30/TokenMind';

const versionSrc = await readFile(at('packages/core/src/version.ts'), 'utf8');
const version = /TOKENMIND_VERSION = '([^']+)'/.exec(versionSrc)?.[1];
if (!version) throw new Error('TOKENMIND_VERSION not found');
if (!existsSync(at('apps/dashboard/dist/index.html'))) throw new Error('Build the dashboard first: pnpm build');

const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);
const banner = [
  '// TokenMind service, bundled from https://github.com/avneesh30/TokenMind (MIT).',
  "import { createRequire as __tmCreateRequire } from 'node:module';",
  'const require = __tmCreateRequire(import.meta.url);',
].join('\n');

await rm(OUT, { recursive: true, force: true });
await mkdir(path.join(OUT, 'lib'), { recursive: true });

for (const [entry, file] of [
  ['apps/daemon/src/main.ts', 'daemon.mjs'],
  ['apps/cli/src/main.ts', 'cli.mjs'],
] as const) {
  await build({
    input: at(entry),
    platform: 'node',
    external: (id) => builtins.has(id),
    logLevel: 'warn',
    output: { file: path.join(OUT, 'lib', file), format: 'esm', banner, minify: false, codeSplitting: false },
  });
  console.log(`lib/${file}`);
}

await cp(at('apps/dashboard/dist'), path.join(OUT, 'dashboard'), { recursive: true });
await mkdir(path.join(OUT, 'plugin-scripts'), { recursive: true });
for (const f of ['statusline.mjs', 'lib.mjs']) await cp(at(`plugins/claude-code/scripts/${f}`), path.join(OUT, 'plugin-scripts', f));
await mkdir(path.join(OUT, 'bin'), { recursive: true });
await writeFile(path.join(OUT, 'bin', 'tokenmind.mjs'), "#!/usr/bin/env node\nimport '../lib/cli.mjs';\n");
await chmod(path.join(OUT, 'bin', 'tokenmind.mjs'), 0o755);
await cp(at('LICENSE'), path.join(OUT, 'LICENSE'));
await cp(at('scripts/npm-README.md'), path.join(OUT, 'README.md'));

const pkg = {
  name: 'tokenmind',
  version,
  description: 'Local context, memory and session manager for Claude Code: the TokenMind service (daemon, CLI and dashboard) used by the TokenMind plugin.',
  license: 'MIT',
  author: 'Avneesh <avneesh.kumar10@gmail.com>',
  homepage: REPO,
  repository: { type: 'git', url: `git+${REPO}.git` },
  bugs: { url: `${REPO}/issues` },
  keywords: ['claude-code', 'claude', 'context', 'memory', 'sessions', 'local-first'],
  type: 'module',
  bin: { tokenmind: 'bin/tokenmind.mjs' },
  engines: { node: '>=24' },
  files: ['bin', 'lib', 'dashboard', 'plugin-scripts', 'README.md', 'LICENSE'],
};
await writeFile(path.join(OUT, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`dist/npm/tokenmind · tokenmind@${version}`);
