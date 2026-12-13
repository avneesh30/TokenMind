import { describe, expect, it } from 'vitest';
import { AUTH, hook, testServer } from './helpers.ts';

async function withMemory() {
  const t = await testServer();
  const first = (await t.app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }, { eventId: '00000000-0000-4000-8000-000000000001' }) })).json();
  const projectId: string = first.projectId;
  t.store.memory.create({ projectId, category: 'convention', summary: 'Relative imports end in .ts', pinned: true });
  t.store.memory.create({ projectId, category: 'decision', summary: 'SQLite through node:sqlite', body: 'No native addons.' });
  return { ...t, projectId };
}

const start = (source: string, sessionId = 'cc-2') => hook('SessionStart', { source, session_id: sessionId });

describe('startup memory packet', () => {
  it('injects a bounded packet of this project, records it, and says so to the user', async () => {
    const { app, store, projectId } = await withMemory();
    const r = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: start('startup') })).json();
    expect(r.hookOutput.additionalContext).toMatch(/^<tokenmind-memory kind="startup" project="crm">/);
    expect(r.hookOutput.additionalContext).toContain('[convention, pinned] Relative imports end in .ts');
    expect(r.hookOutput.additionalContext).toContain('SQLite through node:sqlite — No native addons.');
    expect(r.hookOutput.systemMessage).toMatch(/^TokenMind active · crm · session #\d+ \(startup\) · 2 memory records stored, 2 injected \(~\d+ tokens, estimate\) · native mode$/);

    const rows = store.injections.forSession(projectId, r.sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'startup_memory', eventId: r.eventId });
    expect(rows[0]!.recordIds).toHaveLength(2);
    expect(rows[0]!.tokensEstimate).toBeLessThanOrEqual(1500);

    const ui = (await app.inject({ method: 'GET', url: `/api/v1/ui/session?cwd=/w/crm/src&claudeSessionId=cc-2`, headers: AUTH })).json();
    expect(ui.memory).toMatchObject({ total: 2, injectedRecords: 2, injectedKinds: ['startup_memory'] });
    expect(ui.memory.injectedTokens).toBe(rows[0]!.tokensEstimate);
  });

  it('never injects the same records twice in one session, and skips clear and compact', async () => {
    const { app } = await withMemory();
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: start('startup') });
    const resumed = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: start('resume') })).json();
    expect(resumed.hookOutput.additionalContext).toBeUndefined();
    expect(resumed.hookOutput.systemMessage).toContain('none injected');
    for (const source of ['clear', 'compact']) {
      const r = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: start(source, `cc-${source}`) })).json();
      expect(r.hookOutput.additionalContext).toBeUndefined();
    }
  });

  it('sends nothing to the model when startup injection is off, or the hook event is a retry', async () => {
    const { app } = await withMemory();
    const ev = start('startup', 'cc-3');
    const once = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: ev })).json();
    const retry = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: ev })).json();
    expect(once.hookOutput.additionalContext).toBeDefined();
    expect(retry.duplicate).toBe(true);
    expect(retry.hookOutput?.additionalContext).toBeUndefined();

    await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: AUTH, payload: { scope: 'global', patch: { memory: { startupInjection: false } } } });
    const off = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: start('startup', 'cc-4') })).json();
    expect(off.hookOutput.additionalContext).toBeUndefined();
    expect(off.hookOutput.systemMessage).toContain('none injected');
  });
});
