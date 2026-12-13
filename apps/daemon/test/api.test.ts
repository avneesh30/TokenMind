import { describe, expect, it } from 'vitest';
import { AUTH, hook, testServer } from './helpers.ts';

describe('project, session and settings API', () => {
  it('attaches, lists, renames, detaches and deletes only with confirmation', async () => {
    const { app } = await testServer();
    const created = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: AUTH, payload: { path: '/w/shop/sub', displayName: 'Shop' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().project.id as string;
    expect((await app.inject({ method: 'POST', url: '/api/v1/projects', headers: AUTH, payload: { path: '/w/shop' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects', headers: AUTH })).json().projects).toHaveLength(1);
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/projects/${id}`, headers: AUTH, payload: { displayName: 'Shop UI', status: 'detached' } });
    expect(patched.json().project).toMatchObject({ displayName: 'Shop UI', status: 'detached' });
    const noConfirm = await app.inject({ method: 'DELETE', url: `/api/v1/projects/${id}`, headers: AUTH });
    expect(noConfirm.statusCode).toBe(409);
    expect(noConfirm.json().error.code).toBe('confirmation_required');
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/${id}?confirm=${id}`, headers: AUTH })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/v1/projects/${id}`, headers: AUTH })).statusCode).toBe(404);
  });

  it('scopes sessions by project', async () => {
    const { app } = await testServer();
    const a = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) })).json();
    const b = (await app.inject({ method: 'POST', url: '/api/v1/projects', headers: AUTH, payload: { path: '/w/other' } })).json();
    expect((await app.inject({ method: 'GET', url: `/api/v1/sessions/${a.sessionId}?projectId=${a.projectId}`, headers: AUTH })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/v1/sessions/${a.sessionId}?projectId=${b.project.id}`, headers: AUTH })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/sessions/${a.sessionId}`, headers: AUTH })).statusCode).toBe(422);
  });

  it('validates settings patches', async () => {
    const { app } = await testServer();
    const patch = (payload: unknown) => app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: AUTH, payload: payload as object });
    expect((await patch({ patch: { prepareThreshold: 75, handoffThreshold: 85 } })).json().effective).toMatchObject({ prepareThreshold: 75, handoffThreshold: 85 });
    expect((await patch({ patch: { prepareThreshold: 90 } })).statusCode).toBe(422);
    expect((await patch({ patch: { notASetting: 1 } })).json().error.message).toMatch(/Unknown setting/);
    expect((await patch({ patch: { budgets: { nope: 1 } } })).statusCode).toBe(422);
    const got = await app.inject({ method: 'GET', url: '/api/v1/settings', headers: AUTH });
    expect(got.json().globalPatch).toEqual({ prepareThreshold: 75, handoffThreshold: 85 });
  });

  it('reports status honestly, including unknown context telemetry', async () => {
    const { app } = await testServer();
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) });
    const s = (await app.inject({ method: 'GET', url: '/api/v1/status', headers: AUTH })).json();
    expect(s.activeSessions).toHaveLength(1);
    expect(s.events.byHook.SessionStart).toBe(1);
    expect(s.telemetry.contextOccupancy).toBe('unknown');
    const caps = (await app.inject({ method: 'GET', url: '/api/v1/capabilities', headers: AUTH })).json();
    expect(caps.adapters[0].capabilities).toMatchObject({ observeEvents: true, startSession: false });
  });

  it('pages events by cursor', async () => {
    const { app } = await testServer();
    for (const id of ['p1', 'p2', 'p3']) {
      await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('UserPromptSubmit', { prompt_id: id }) });
    }
    const page = (await app.inject({ method: 'GET', url: '/api/v1/events?cursor=0&limit=2', headers: AUTH })).json();
    expect(page.events).toHaveLength(2);
    const rest = (await app.inject({ method: 'GET', url: `/api/v1/events?cursor=${page.nextCursor}`, headers: AUTH })).json();
    expect(rest.events.length).toBeGreaterThan(0);
    expect(rest.events[0].seq).toBeGreaterThan(page.nextCursor);
  });
});
