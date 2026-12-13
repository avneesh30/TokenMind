import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runtimePaths } from '@tokenmind/core';
import { Store } from '@tokenmind/storage';
import { afterAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/server.ts';
import { AUTH, fakeWs, hook, testServer, TOKEN } from './helpers.ts';

const tmpDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tmpDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function signedIn() {
  const t = await testServer();
  const { code } = (await t.app.inject({ method: 'POST', url: '/api/v1/auth/bootstrap', headers: AUTH })).json();
  const ex = await t.app.inject({ method: 'POST', url: '/api/v1/auth/exchange', headers: { origin: 'http://localhost:80' }, payload: { code } });
  const cookie = String(ex.headers['set-cookie']).split(';')[0]!;
  return { ...t, cookie, code };
}

describe('browser sign-in', () => {
  it('needs the token to issue a code, and a code works only once', async () => {
    const { app, code, cookie } = await signedIn();
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/bootstrap' })).statusCode).toBe(401);
    expect(cookie).toMatch(/^tm_session=.{20,}/);
    const again = await app.inject({ method: 'POST', url: '/api/v1/auth/exchange', payload: { code } });
    expect(again.statusCode).toBe(401);
    expect(again.json().error.code).toBe('invalid_code');
  });

  it('sets an HttpOnly, SameSite=Strict cookie that authorises API reads', async () => {
    const t = await testServer();
    const { code } = (await t.app.inject({ method: 'POST', url: '/api/v1/auth/bootstrap', headers: AUTH })).json();
    const ex = await t.app.inject({ method: 'POST', url: '/api/v1/auth/exchange', payload: { code } });
    expect(String(ex.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict; Path=\//);
    const cookie = String(ex.headers['set-cookie']).split(';')[0]!;
    const who = await t.app.inject({ method: 'GET', url: '/api/v1/auth/session', headers: { cookie } });
    expect(who.json()).toEqual({ authenticated: true, via: 'cookie' });
  });

  it('rejects cookie writes without a same-origin Origin header', async () => {
    const { app, cookie } = await signedIn();
    const body = { patch: { prepareThreshold: 65 } };
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: { cookie }, payload: body })).json().error.code).toBe('origin_required');
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: { cookie, origin: 'https://evil.example' }, payload: body })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: { cookie, origin: 'http://localhost:80' }, payload: body })).statusCode).toBe(200);
  });

  it('logs out', async () => {
    const { app, cookie } = await signedIn();
    await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie, origin: 'http://localhost:80' } });
    expect((await app.inject({ method: 'GET', url: '/api/v1/status', headers: { cookie } })).statusCode).toBe(401);
  });

  it('rejects a forged cookie', async () => {
    const { app } = await testServer();
    expect((await app.inject({ method: 'GET', url: '/api/v1/status', headers: { cookie: 'tm_session=forged' } })).statusCode).toBe(401);
  });
});

describe('memory API', () => {
  async function withProject() {
    const t = await testServer();
    const { projectId } = (await t.app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) })).json();
    return { ...t, projectId: projectId as string };
  }

  it('creates, lists, edits, pins, invalidates and deletes', async () => {
    const { app, projectId } = await withProject();
    const created = await app.inject({ method: 'POST', url: '/api/v1/memory', headers: AUTH, payload: { projectId, category: 'convention', summary: 'Use Zod at every API boundary' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().record.id;
    const list = (await app.inject({ method: 'GET', url: `/api/v1/memory?projectId=${projectId}`, headers: AUTH })).json();
    expect(list.total).toBe(1);
    expect(list.records[0].estimatedTokens).toBeGreaterThan(0);
    expect(list.tokenMethod).toBe('chars/4 estimate');
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/memory/${id}`, headers: AUTH, payload: { projectId, pinned: true, status: 'invalidated' } });
    expect(patched.json().record).toMatchObject({ pinned: true, status: 'invalidated' });
    expect((await app.inject({ method: 'GET', url: `/api/v1/memory?projectId=${projectId}&status=active`, headers: AUTH })).json().records).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/memory/${id}?projectId=${projectId}`, headers: AUTH })).statusCode).toBe(204);
  });

  it('searches with a budget preview, and stays inside the project', async () => {
    const { app, projectId } = await withProject();
    const other = (await app.inject({ method: 'POST', url: '/api/v1/projects', headers: AUTH, payload: { path: '/w/other' } })).json().project.id;
    for (const summary of ['Login uses JWT refresh tokens', 'Refresh tokens rotate every day']) {
      await app.inject({ method: 'POST', url: '/api/v1/memory', headers: AUTH, payload: { projectId, category: 'decision', summary } });
    }
    const r = (await app.inject({ method: 'POST', url: '/api/v1/memory/search', headers: AUTH, payload: { projectId, query: 'refresh tokens' } })).json();
    expect(r.results).toHaveLength(2);
    expect(r.preview).toMatchObject({ budgetTokens: 1500, method: 'chars/4 estimate' });
    expect(r.preview.includedIds).toHaveLength(2);
    expect((await app.inject({ method: 'POST', url: '/api/v1/memory/search', headers: AUTH, payload: { projectId: other, query: 'refresh tokens' } })).json().results).toEqual([]);
    const id = r.results[0].id;
    expect((await app.inject({ method: 'GET', url: `/api/v1/memory/${id}?projectId=${other}`, headers: AUTH })).statusCode).toBe(404);
  });

  it('validates input', async () => {
    const { app, projectId } = await withProject();
    expect((await app.inject({ method: 'POST', url: '/api/v1/memory', headers: AUTH, payload: { projectId, category: 'nope', summary: 'x' } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/memory/mem_x', headers: AUTH, payload: { projectId } })).statusCode).toBe(422);
  });
});

describe('insight endpoints', () => {
  it('reports analytics from measured events and refuses to invent token numbers', async () => {
    const { app } = await testServer();
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) });
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('Stop', {}) });
    const a = (await app.inject({ method: 'GET', url: '/api/v1/analytics?days=7', headers: AUTH })).json();
    expect(a.events.byHook).toEqual(expect.arrayContaining([{ hook: 'SessionStart', events: 1 }, { hook: 'Stop', events: 1 }]));
    expect(a.events.byDay[0].events).toBe(2);
    expect(a.usage).toMatchObject({ samples: 0, status: 'no_source' });
    expect(a.overhead).toBeNull();
    expect(a.savings).toBeNull();
  });

  it('returns empty task, checkpoint and model lists with their source', async () => {
    const { app } = await testServer();
    const { projectId } = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', {}) })).json();
    expect((await app.inject({ method: 'GET', url: `/api/v1/tasks?projectId=${projectId}`, headers: AUTH })).json().tasks).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/api/v1/checkpoints?projectId=${projectId}`, headers: AUTH })).json().checkpoints).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/v1/models', headers: AUTH })).json()).toMatchObject({ models: [] });
  });

  it('exports a project as a downloadable JSON file', async () => {
    const { app } = await testServer();
    const { projectId } = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', {}) })).json();
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/export`, headers: AUTH });
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="tokenmind-crm\.json"/);
    expect(res.json().tables.physical_sessions).toHaveLength(1);
  });

  it('resets project settings to the inherited values', async () => {
    const { app } = await testServer();
    const { projectId } = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', {}) })).json();
    await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: AUTH, payload: { projectId, patch: { prepareThreshold: 60 } } });
    const reset = await app.inject({ method: 'DELETE', url: `/api/v1/settings?projectId=${projectId}`, headers: AUTH });
    expect(reset.json().effective.prepareThreshold).toBe(70);
  });

  it('runs diagnostics, stores the run and returns it as latest', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-diag-'));
    tmpDirs.push(dir);
    const store = Store.open(':memory:');
    const { app } = await buildServer({ store, token: TOKEN, paths: runtimePaths(dir), ingest: { resolveWorkspace: async (c) => fakeWs(c) } });
    expect((await app.inject({ method: 'GET', url: '/api/v1/diagnostics/latest', headers: AUTH })).json().latest).toBeNull();
    const run = (await app.inject({ method: 'POST', url: '/api/v1/integration/diagnostics', headers: AUTH })).json();
    expect(run.results.length).toBeGreaterThan(10);
    const latest = (await app.inject({ method: 'GET', url: '/api/v1/diagnostics/latest', headers: AUTH })).json().latest;
    expect(latest.runId).toBe(run.runId);
    expect(latest.results.map((r: { id: string }) => r.id)).toContain('storage.fts5');
  });
});

describe('dashboard static serving', () => {
  it('serves index.html with a strict CSP, falls back for client routes, and keeps API 404s', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-dash-'));
    tmpDirs.push(dir);
    await mkdir(path.join(dir, 'assets'));
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>TokenMind</title>');
    await writeFile(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
    const { app } = await buildServer({ store: Store.open(':memory:'), token: TOKEN, dashboardDir: dir });
    const index = await app.inject({ method: 'GET', url: '/', headers: { host: '127.0.0.1:47821' } });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain('<title>TokenMind</title>');
    const csp = String(index.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain('connect-src \'self\' ws://127.0.0.1:47821');
    expect((await app.inject({ method: 'GET', url: '/assets/app.js' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/sessions' })).body).toContain('<title>TokenMind</title>');
    expect((await app.inject({ method: 'GET', url: '/assets/missing.js' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/v1/missing', headers: AUTH })).json().error.code).toBe('not_found');
  });
});

describe('BrowserAuth', () => {
  it('expires codes after 60 s and sessions after 12 h', async () => {
    const { BrowserAuth } = await import('../src/browser-auth.ts');
    const auth = new BrowserAuth();
    const t = 1_000_000;
    const { code } = auth.issueCode(t);
    expect(auth.exchange(code, t + 61_000)).toBeNull();
    const fresh = auth.issueCode(t);
    const s = auth.exchange(fresh.code, t + 1000)!;
    expect(auth.valid(s.sessionId, t + 2000)).toBe(true);
    expect(auth.valid(s.sessionId, t + 1000 + 12 * 3600_000 + 1)).toBe(false);
  });
});
