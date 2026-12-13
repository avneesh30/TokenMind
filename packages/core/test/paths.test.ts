import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock, ensureAuthToken, ensureDataDir, isGroupOrWorldReadable, readAuthToken, resolveDataDir, runtimePaths } from '../src/index.ts';

const dirs: string[] = [];
async function tempPaths() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-paths-'));
  dirs.push(dir);
  const p = runtimePaths(path.join(dir, 'home'));
  await ensureDataDir(p);
  return p;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('runtime paths', () => {
  it('picks platform data directories and honours TOKENMIND_HOME', () => {
    expect(resolveDataDir({ TOKENMIND_HOME: '/x/y' }, 'darwin', '/h')).toBe('/x/y');
    expect(resolveDataDir({}, 'darwin', '/h')).toBe('/h/Library/Application Support/TokenMind');
    expect(resolveDataDir({}, 'linux', '/h')).toBe('/h/.local/share/tokenmind');
    expect(resolveDataDir({ XDG_DATA_HOME: '/xdg' }, 'linux', '/h')).toBe('/xdg/tokenmind');
  });

  it('creates an owner-only data dir and token, and reuses the token', async () => {
    const p = await tempPaths();
    const a = await ensureAuthToken(p);
    const b = await ensureAuthToken(p);
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(b).toBe(a);
    expect(await isGroupOrWorldReadable(p.tokenPath)).toBe(false);
    expect((await stat(p.dataDir)).mode & 0o077).toBe(0);
  });

  it('ignores a malformed token file', async () => {
    const p = await tempPaths();
    await writeFile(p.tokenPath, 'not-a-token');
    expect(await readAuthToken(p)).toBeNull();
  });

  it('holds an exclusive lock and replaces a stale one', async () => {
    const p = await tempPaths();
    const release = await acquireLock(p.lockPath);
    expect(release).not.toBeNull();
    expect(await acquireLock(p.lockPath)).toBeNull();
    await release?.();
    await writeFile(p.lockPath, '999999'); // a pid that is not running
    const again = await acquireLock(p.lockPath);
    expect(again).not.toBeNull();
    await again?.();
  });
});
