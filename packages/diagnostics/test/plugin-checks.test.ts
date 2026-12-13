import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runtimePaths, type RuntimePaths } from '@tokenmind/core';
import { PLUGIN_CHECKS, Shared, type DoctorContext } from '../src/index.ts';

const PLUGIN_DIR = fileURLToPath(new URL('../../../plugins/claude-code/', import.meta.url));
let dir: string;
let paths: RuntimePaths;

/** A stand-in `claude` binary that prints a fixed plugin list and version. */
async function fakeClaude(list: unknown, version = '2.1.345 (Claude Code)'): Promise<string> {
  const bin = path.join(dir, 'claude');
  await writeFile(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo '${version}'; else cat <<'JSON'\n${JSON.stringify(list)}\nJSON\nfi\n`);
  await chmod(bin, 0o755);
  return bin;
}

async function run(id: string, ctx: Partial<DoctorContext>) {
  const check = PLUGIN_CHECKS.find((c) => c.id === id)!;
  const full: DoctorContext = { paths, pluginDir: PLUGIN_DIR, claudeSettingsPath: path.join(dir, 'settings.json'), ...ctx };
  return check.run(full, new Shared(full));
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tm-diag-'));
  paths = runtimePaths(path.join(dir, 'data'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('plugin doctor checks', () => {
  it('reads plugin state from `claude plugin list --json`', async () => {
    expect((await run('plugin.installed', { claudeBinary: await fakeClaude([]) })).status).toBe('warn');
    const ok = await run('plugin.installed', { claudeBinary: await fakeClaude([{ id: 'tokenmind@local', version: '0.1.0', scope: 'user', enabled: true, installPath: PLUGIN_DIR, errors: [] }]) });
    expect(ok).toMatchObject({ status: 'pass', message: 'tokenmind@local v0.1.0 (user), enabled' });
    const off = await run('plugin.installed', { claudeBinary: await fakeClaude([{ id: 'tokenmind@local', enabled: false }]) });
    expect(off.status).toBe('warn');
    const broken = await run('plugin.installed', { claudeBinary: await fakeClaude([{ id: 'tokenmind@local', enabled: true, errors: ['bad hooks'] }]) });
    expect(broken.status).toBe('fail');
    expect((await run('plugin.installed', { claudeBinary: path.join(dir, 'missing') })).status).toBe('warn');
  });

  it('compares installed hooks with the manifest', async () => {
    const same = await run('plugin.hooks', { claudeBinary: await fakeClaude([{ id: 'tokenmind@local', enabled: true, installPath: PLUGIN_DIR }]) });
    expect(same.status).toBe('pass');
    const old = path.join(dir, 'old-plugin');
    await mkdir(path.join(old, 'hooks'), { recursive: true });
    await writeFile(path.join(old, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] } }));
    const stale = await run('plugin.hooks', { claudeBinary: await fakeClaude([{ id: 'tokenmind@local', enabled: true, installPath: old }]) });
    expect(stale.status).toBe('warn');
    expect(stale.message).toContain('UserPromptSubmit');
  });

  it('runs the retrieval and isolation fixture in memory', async () => {
    expect(await run('memory.fixture', {})).toMatchObject({ status: 'pass' });
  });

  it('reports a status line that is not TokenMind as a warning, without changing it', async () => {
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'echo mine' } }));
    const r = await run('statusline', {});
    expect(r.status).toBe('warn');
    expect(r.message).toContain('echo mine');
  });

  it('reports recent hook client errors', async () => {
    expect((await run('plugin.hook_errors', {})).status).toBe('pass');
    await mkdir(paths.logsDir, { recursive: true });
    await writeFile(path.join(paths.logsDir, 'hook-errors.log'), `${JSON.stringify({ at: new Date().toISOString(), hook: 'Stop', error: 'timeout' })}\n`);
    expect(await run('plugin.hook_errors', {})).toMatchObject({ status: 'warn' });
  });

  it('flags an untested Claude Code version as a warning', async () => {
    expect((await run('versions', { claudeBinary: await fakeClaude([], '2.1.345 (Claude Code)') })).status).toBe('pass');
    expect((await run('versions', { claudeBinary: await fakeClaude([], '9.9.9 (Claude Code)') })).status).toBe('warn');
    const old = await run('versions', { claudeBinary: await fakeClaude([], '2.1.220 (Claude Code)') });
    expect(old.status).toBe('warn');
    expect(old.message).toMatch(/older than the 2\.1\.345 the plugin needs/);
  });
});
