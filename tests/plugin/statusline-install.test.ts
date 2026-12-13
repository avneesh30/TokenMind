import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runtimePaths, type RuntimePaths } from '@tokenmind/core';
import { applyStatusLine, planStatusLine } from '../../apps/cli/src/statusline.ts';

/** Every test uses a throwaway settings file through TOKENMIND_CLAUDE_SETTINGS; the real one is never read. */
let dir: string;
let paths: RuntimePaths;
let env: NodeJS.ProcessEnv;
let settings: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tm-sl-'));
  paths = runtimePaths(path.join(dir, 'data'));
  await mkdir(paths.dataDir, { recursive: true });
  settings = path.join(dir, 'claude', 'settings.json');
  env = { TOKENMIND_CLAUDE_SETTINGS: settings };
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const read = async () => JSON.parse(await readFile(settings, 'utf8'));

describe('status line installer', () => {
  it('plans without writing anything', async () => {
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, '{"model":"opus"}');
    const plan = await planStatusLine(paths, 'install', env);
    expect(plan.action).toBe('install');
    expect(await readFile(settings, 'utf8')).toBe('{"model":"opus"}');
  });

  it('composes with an existing status line, keeps other keys and indentation, and restores it on uninstall', async () => {
    await mkdir(path.dirname(settings), { recursive: true });
    const original = '{\n    "model": "opus",\n    "statusLine": { "type": "command", "command": "echo mine", "padding": 2, "refreshInterval": 5 }\n}\n';
    await writeFile(settings, original);
    const plan = await planStatusLine(paths, 'install', env);
    expect(plan.composedWith).toBe('echo mine');
    const { backup } = await applyStatusLine(paths, plan);
    expect(await readFile(backup!, 'utf8')).toBe(original);
    const after = await read();
    expect(after.model).toBe('opus');
    expect(after.statusLine).toEqual({ type: 'command', command: `node "${path.join(paths.dataDir, 'bin', 'statusline.mjs')}"`, padding: 2, refreshInterval: 5 });
    expect(await readFile(settings, 'utf8')).toContain('\n    "model"');
    expect(JSON.parse(await readFile(path.join(paths.dataDir, 'statusline.json'), 'utf8')).command).toBe('echo mine');
    await readFile(path.join(paths.dataDir, 'bin', 'statusline.mjs'));
    await readFile(path.join(paths.dataDir, 'bin', 'lib.mjs'));

    expect((await planStatusLine(paths, 'install', env)).action).toBe('already_installed');
    await applyStatusLine(paths, await planStatusLine(paths, 'uninstall', env));
    expect((await read()).statusLine).toEqual({ type: 'command', command: 'echo mine', padding: 2, refreshInterval: 5 });
  });

  it('installs into a missing settings file and removes the key on uninstall', async () => {
    await applyStatusLine(paths, await planStatusLine(paths, 'install', env));
    expect((await read()).statusLine.command).toContain('statusline.mjs');
    await applyStatusLine(paths, await planStatusLine(paths, 'uninstall', env));
    expect(await read()).toEqual({});
  });

  it('refuses to touch invalid JSON and settings that changed after the plan', async () => {
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, '{ "model": ');
    await expect(planStatusLine(paths, 'install', env)).rejects.toThrow(/not valid JSON/);
    await writeFile(settings, '{}');
    const plan = await planStatusLine(paths, 'install', env);
    await writeFile(settings, '{"statusLine":{"type":"command","command":"echo late"}}');
    await expect(applyStatusLine(paths, plan)).rejects.toThrow(/changed since the plan/);
    expect((await read()).statusLine.command).toBe('echo late');
  });

  it('does nothing on uninstall when it is not installed', async () => {
    await mkdir(path.dirname(settings), { recursive: true });
    await writeFile(settings, '{"statusLine":{"type":"command","command":"echo mine"}}');
    const plan = await planStatusLine(paths, 'uninstall', env);
    expect(plan.action).toBe('not_installed');
    expect(await applyStatusLine(paths, plan)).toEqual({ backup: null });
  });
});
