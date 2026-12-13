import { describe, expect, it } from 'vitest';
import { AUTH, hook, testServer } from './helpers.ts';

type Payload = { prompt: unknown; tool_input: { file_path: string; content: unknown }; tool_response: unknown };

const post = (app: Awaited<ReturnType<typeof testServer>>['app'], body: unknown) =>
  app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: body as object });

describe('hook event ingest', () => {
  it('SessionStart attaches the project and registers a session in a new conversation', async () => {
    const { app, store } = await testServer();
    const res = await post(app, hook('SessionStart', { source: 'startup', model: 'claude-sonnet-5-5', session_title: 'Auth module' }));
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ accepted: true, duplicate: false });
    const project = store.projects.get(body.projectId);
    expect(project.rootPath).toBe('/w/crm');
    const session = store.sessions.get(project.id, body.sessionId);
    expect(session).toMatchObject({ providerSessionId: 'cc-1', state: 'ACTIVE', startSource: 'startup', model: 'claude-sonnet-5-5', eventCount: 1, mode: 'native' });
    expect(store.conversations.get(project.id, session.logicalConversationId).title).toBe('Auth module');
    const types = store.events.listAfter(0).map((e) => e.type);
    expect(types).toEqual(['project_attached', 'session_registered', 'hook']);
  });

  it('ignores a repeated delivery, by event id or by identical content', async () => {
    const { app, store } = await testServer();
    const e = hook('UserPromptSubmit', { prompt: 'add login', prompt_id: 'p1' });
    expect((await post(app, e)).statusCode).toBe(201);
    const again = await post(app, e);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true });
    const sameContent = await post(app, { ...e, eventId: crypto.randomUUID() });
    expect(sameContent.json()).toMatchObject({ duplicate: true });
    const p = store.projects.list()[0]!;
    expect(store.sessions.listByProject(p.id)[0]?.eventCount).toBe(1);
  });

  it('stores metadata but not prompt text or file contents without consent', async () => {
    const { app, store } = await testServer();
    await post(app, hook('UserPromptSubmit', { prompt: 'my secret plan', prompt_id: 'p1' }));
    await post(app, hook('PostToolUse', { tool_name: 'Write', tool_use_id: 't1', tool_input: { file_path: '/w/crm/a.ts', content: 'export const x = 1;' }, tool_response: { ok: true } }));
    const [prompt, tool] = store.events.listAfter(0).filter((e) => e.type === 'hook').map((e) => e.payload as Payload);
    expect(prompt!.prompt).toMatchObject({ omitted: true, chars: 14 });
    expect(JSON.stringify(prompt)).not.toContain('secret plan');
    expect(tool!.tool_input.file_path).toBe('/w/crm/a.ts');
    expect(tool!.tool_input.content).toMatchObject({ omitted: true });
    expect(tool!.tool_response).toMatchObject({ omitted: true });
  });

  it('stores redacted content once transcript indexing is enabled', async () => {
    const { app, store } = await testServer();
    await post(app, hook('SessionStart', { source: 'startup' }));
    const projectId = store.projects.list()[0]!.id;
    store.settings.updateProject(projectId, { memory: { transcriptIndexing: true } });
    await post(app, hook('UserPromptSubmit', { prompt: 'use DB_PASSWORD=hunter2hunter2 here', prompt_id: 'p2' }));
    const last = store.events.listAfter(0).at(-1)!.payload as { prompt: string };
    expect(last.prompt).toBe('use DB_PASSWORD=[REDACTED] here');
  });

  it('registers a session first seen mid-session, and ends it on SessionEnd', async () => {
    const { app, store } = await testServer();
    const first = (await post(app, hook('Stop', { stop_hook_active: false }))).json();
    const p = store.projects.get(first.projectId);
    expect(store.sessions.get(p.id, first.sessionId).startSource).toBe('observed_mid_session');
    await post(app, hook('SessionEnd', { reason: 'clear' }));
    expect(store.sessions.get(p.id, first.sessionId)).toMatchObject({ state: 'ENDED', endReason: 'clear' });
    // Resume of the same session id reactivates it in the same conversation.
    await post(app, hook('SessionStart', { source: 'resume' }));
    expect(store.sessions.get(p.id, first.sessionId).state).toBe('ACTIVE');
  });

  it('a new session id after /clear gets its own session row', async () => {
    const { app, store } = await testServer();
    await post(app, hook('SessionStart', { source: 'startup' }));
    await post(app, hook('SessionEnd', { reason: 'clear' }));
    await post(app, hook('SessionStart', { source: 'clear', session_id: 'cc-2' }));
    const p = store.projects.list()[0]!;
    const sessions = store.sessions.listByProject(p.id);
    expect(sessions.map((s) => s.providerSessionId).sort()).toEqual(['cc-1', 'cc-2']);
    expect(sessions.find((s) => s.providerSessionId === 'cc-2')?.startSource).toBe('clear');
  });

  it('does not record events for a detached project', async () => {
    const { app, store } = await testServer();
    const { projectId } = (await post(app, hook('SessionStart', { source: 'startup' }))).json();
    store.projects.patch(projectId, { status: 'detached' });
    const before = store.events.latestSeq();
    const res = await post(app, hook('Stop', {}));
    expect(res.json()).toMatchObject({ accepted: false, reason: 'project_detached' });
    expect(store.events.latestSeq()).toBe(before);
  });

  it('rejects malformed envelopes', async () => {
    const { app } = await testServer();
    expect((await post(app, { hello: 'world' })).statusCode).toBe(422);
    const mismatch = hook('Stop', {});
    mismatch.hookEventName = 'SessionStart';
    expect((await post(app, mismatch)).json().error.code).toBe('validation_error');
  });
});
