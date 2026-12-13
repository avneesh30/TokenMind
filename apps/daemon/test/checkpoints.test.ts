import { describe, expect, it } from 'vitest';
import { workingTreeSummary } from '../src/checkpoints.ts';
import { AUTH, hook, testServer } from './helpers.ts';

describe('checkpoint API', () => {
  it('builds a checkpoint from recorded hook events, validates it and previews the continuation', async () => {
    const { app } = await testServer();
    const send = async (name: string, payload: Record<string, unknown>) =>
      (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook(name, payload) })).json();
    const start = await send('SessionStart', { source: 'startup' });
    await send('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Fix the invoice total', status: 'in_progress', activeForm: 'Fixing' }] }, tool_response: { ok: true } });
    await send('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/w/crm/src/invoice.ts', old_string: 'secret body', new_string: 'x' }, tool_response: 'ok' });
    await send('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1' });

    const created = await app.inject({ method: 'POST', url: '/api/v1/checkpoints', headers: AUTH, payload: { projectId: start.projectId, sessionId: start.sessionId } });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body.valid).toBe(true);
    expect(body.checkpoint.status).toBe('pending');
    expect(body.payload).toMatchObject({
      objective: 'Fix the invoice total',
      pendingSteps: ['Fix the invoice total (in progress)'],
      relevantFiles: [{ path: 'src/invoice.ts', note: 'edited' }],
      testResults: [{ command: 'npm test', passed: false, summary: 'Exit code 1' }],
    });
    expect(JSON.stringify(body.payload)).not.toContain('secret body');
    expect(body.continuation.text).toContain('Next action: Continue: Fix the invoice total');
    expect(body.continuation.tokens).toBeLessThanOrEqual(3000);

    const again = (await app.inject({ method: 'GET', url: `/api/v1/checkpoints/${body.checkpoint.id}?projectId=${start.projectId}`, headers: AUTH })).json();
    expect(again.payload.checksum).toBe(body.payload.checksum);
    const list = (await app.inject({ method: 'GET', url: `/api/v1/checkpoints?projectId=${start.projectId}`, headers: AUTH })).json();
    expect(list.checkpoints).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/checkpoints/nope?projectId=${start.projectId}`, headers: AUTH })).statusCode).toBe(404);
  });

  it('summarises the working tree without listing every path', () => {
    expect(workingTreeSummary('')).toBe('clean');
    expect(workingTreeSummary('M apps/a.ts\n M b.ts\nMM c.ts\n?? d.ts')).toBe('3 changed, 1 untracked: apps/a.ts, b.ts, c.ts, d.ts');
    const many = Array.from({ length: 10 }, (_, i) => ` M src/f${i}.ts`).concat(['?? new.ts']).join('\n');
    expect(workingTreeSummary(many)).toBe('10 changed, 1 untracked: src/f0.ts, src/f1.ts, src/f2.ts, src/f3.ts, src/f4.ts, src/f5.ts, src/f6.ts, src/f7.ts, +3 more');
  });
});
