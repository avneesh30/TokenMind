import { mkdtemp, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultKeyStore, fileStore, memoryStore } from '../src/shield.ts';
import { AUTH, hook, testServer } from './helpers.ts';

// Every value is made up for the test.
const VALUES = [
  { value: 'dev-only-postgres-password', kind: 'postgres_password', category: 'secret' },
  { value: 'ravi.kumar@gmail.com', kind: 'email', category: 'pii' },
];

async function attached() {
  const t = await testServer();
  await t.app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) });
  return t;
}

describe('Secret Shield vault', () => {
  it('numbers each value once per project and stores no value in the clear', async () => {
    const { app, store } = await attached();
    const first = (await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/w/crm/src', claudeSessionId: 'cc-1', values: VALUES } })).json();
    expect(first.refs).toEqual([{ n: 1, kind: 'postgres_password', isNew: true }, { n: 2, kind: 'email', isNew: true }]);
    const again = (await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/w/crm', values: [VALUES[1]] } })).json();
    expect(again.refs).toEqual([{ n: 2, kind: 'email', isNew: false }]);

    const dump = JSON.stringify(store.db.all('SELECT * FROM shield_values'));
    expect(dump).not.toContain('dev-only-postgres-password');
    expect(dump).not.toContain('ravi.kumar');

    const list = (await app.inject({ method: 'GET', url: '/api/v1/shield/values?cwd=/w/crm', headers: AUTH })).json();
    expect(list.values.map((v: { n: number; kind: string; category: string; uses: number }) => [v.n, v.kind, v.category, v.uses])).toEqual([[1, 'postgres_password', 'secret', 0], [2, 'email', 'pii', 0]]);
    expect(JSON.stringify(list)).not.toContain('dev-only-postgres-password');
  });

  it('reveals a value by number and counts the use, and masks a text with every stored value', async () => {
    const { app } = await attached();
    await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/w/crm', values: VALUES } });
    const r = (await app.inject({ method: 'POST', url: '/api/v1/shield/reveal', headers: AUTH, payload: { cwd: '/w/crm', n: 1 } })).json();
    expect(r).toMatchObject({ n: 1, kind: 'postgres_password', value: 'dev-only-postgres-password' });
    const list = (await app.inject({ method: 'GET', url: '/api/v1/shield/values?cwd=/w/crm', headers: AUTH })).json();
    expect(list.values[0].uses).toBe(1);
    const missing = await app.inject({ method: 'POST', url: '/api/v1/shield/reveal', headers: AUTH, payload: { cwd: '/w/crm', n: 9 } });
    expect(missing.statusCode).toBe(404);

    const masked = (await app.inject({ method: 'POST', url: '/api/v1/shield/mask', headers: AUTH, payload: { cwd: '/w/crm', texts: ['pw=dev-only-postgres-password to ravi.kumar@gmail.com'] } })).json();
    expect(masked).toEqual({ texts: ['pw=⟦secret:postgres_password#1⟧ to ⟦secret:email#2⟧'], hidden: 2 });
  });

  it('gives the plugin every stored value, newest first, so a value hidden once stays hidden in later sessions', async () => {
    const { app } = await attached();
    await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/w/crm', values: VALUES } });
    const known = (await app.inject({ method: 'GET', url: '/api/v1/shield/known?cwd=/w/crm', headers: AUTH })).json();
    expect(known.values.map((v: { n: number; kind: string; value: string }) => [v.n, v.kind, v.value])).toEqual([[2, 'email', VALUES[1]!.value], [1, 'postgres_password', 'dev-only-postgres-password']]);
    expect((await app.inject({ method: 'GET', url: '/api/v1/shield/known?cwd=/w/crm' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/v1/shield/known?cwd=/elsewhere', headers: AUTH })).statusCode).toBe(404);
  });

  it('forgets one value or all of them, and needs the token and an attached folder', async () => {
    const { app } = await attached();
    await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/w/crm', values: VALUES } });
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/shield/values?cwd=/w/crm&n=1', headers: AUTH })).json().forgotten).toBe(1);
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/shield/values?cwd=/w/crm', headers: AUTH })).json().forgotten).toBe(1);
    expect((await app.inject({ method: 'POST', url: '/api/v1/shield/register', payload: { cwd: '/w/crm', values: VALUES } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/elsewhere', values: VALUES } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/v1/shield/register', headers: AUTH, payload: { cwd: '/w/crm', values: [{ value: 'x', kind: 'Bad Kind!', category: 'secret' }] } })).statusCode).toBe(422);
  });

  it('keeps its key in a 0600 file where there is no Keychain, and reads the same key again', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-shield-'));
    const file = path.join(dir, 'shield.key');
    const a = await fileStore(file).load();
    const b = await fileStore(file).load();
    expect(a.equals(b)).toBe(true);
    expect(a.length).toBe(32);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readFile(file, 'utf8')).trim()).toBe(a.toString('base64'));
    const paths = { dataDir: dir } as never;
    expect(defaultKeyStore(paths, {}, 'linux').name).toContain('shield.key');
    expect(defaultKeyStore(paths, {}, 'darwin').name).toBe('macOS Keychain');
    expect(defaultKeyStore(paths, { TOKENMIND_SHIELD_KEYSTORE: 'file' }, 'darwin').name).toContain('shield.key');
    expect(defaultKeyStore(undefined).name).toBe(memoryStore().name);
  });
});
