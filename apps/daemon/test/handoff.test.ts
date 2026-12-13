import { describe, expect, it } from 'vitest';
import { AUTH, hook, testServer } from './helpers.ts';

async function setup() {
  const t = await testServer();
  let turn = 0;
  // Real Stop events differ by the assistant's last message; identical payloads are de-duplicated as one delivery.
  const send = async (name: string, payload: Record<string, unknown> = {}) => {
    const p = name === 'Stop' ? { last_assistant_message: `reply ${(turn += 1)}`, ...payload } : payload;
    return (await t.app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook(name, p) })).json();
  };
  const context = async (percent: number) =>
    (await t.app.inject({ method: 'POST', url: '/api/v1/telemetry/context', headers: AUTH, payload: { claudeSessionId: 'cc-1', percent, tokens: percent * 4000, window: 400_000, measuredAgainst: 'compaction' } })).json();
  const start = await send('SessionStart', { source: 'startup' });
  await send('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Ship the export', status: 'in_progress', activeForm: 'Shipping' }] } });
  const state = () => t.store.sessions.get(start.projectId, start.sessionId).state;
  const ui = async () => (await t.app.inject({ method: 'GET', url: '/api/v1/ui/session?cwd=/w/crm/src&claudeSessionId=cc-1', headers: AUTH })).json();
  return { ...t, send, context, start, state, ui };
}

describe('handoff policy', () => {
  it('saves a checkpoint at 70%, asks for /clear once at 80%, and stands down when context falls', async () => {
    const { send, context, state, store, start, ui } = await setup();
    await context(50);
    expect((await send('Stop')).hookOutput).toBeUndefined();
    expect(state()).toBe('ACTIVE');

    await context(72);
    expect((await send('Stop')).hookOutput).toBeUndefined();
    expect(state()).toBe('CHECKPOINT_READY');
    const first = store.checkpoints.latestPending(start.projectId, { sessionId: start.sessionId });
    expect(first?.payload).toMatchObject({ objective: 'Ship the export' });
    expect((await ui()).handoff).toMatchObject({ state: 'CHECKPOINT_READY', suggested: false, checkpoint: { id: first!.id } });

    // A turn is running when the figure arrives, so the end of the turn (Stop) makes the suggestion.
    await send('UserPromptSubmit', { prompt: 'next' });
    await context(83);
    const stop = await send('Stop');
    expect(stop.hookOutput.systemMessage).toMatch(/^TokenMind: context at 83% \(handoff at 80%\)\. A checkpoint of this task is saved\. Run \/clear .* Nothing has switched yet\.$/);
    expect(state()).toBe('WAITING_SAFE_BOUNDARY');
    expect((await ui()).handoff).toMatchObject({ state: 'WAITING_SAFE_BOUNDARY', suggested: true });
    expect((await send('Stop')).hookOutput).toBeUndefined();

    const fell = await context(40);
    expect(fell.handoff).toMatchObject({ action: 'cancelled' });
    expect(state()).toBe('ACTIVE');
    const kinds = store.sessions.transitions(start.projectId, start.sessionId).map((x) => `${x.from}>${x.to}`);
    expect(kinds).toEqual(['ACTIVE>PREPARING', 'PREPARING>CHECKPOINT_READY', 'CHECKPOINT_READY>WAITING_SAFE_BOUNDARY', 'WAITING_SAFE_BOUNDARY>ACTIVE']);
  });

  it('prepares and asks in one step when context jumps past 80%, and runs on an idle context update too', async () => {
    const { send, context, state } = await setup();
    await send('Stop');
    const r = await context(86);
    expect(r.handoff).toMatchObject({ action: 'suggested', percent: 86 });
    expect(r.handoff.message).toContain('Run /clear');
    expect(state()).toBe('WAITING_SAFE_BOUNDARY');
  });

  it('does nothing while a turn is running, or without context figures', async () => {
    const { send, context, state } = await setup();
    await send('UserPromptSubmit', { prompt: 'go' });
    expect((await context(90)).handoff).toBeNull();
    expect(state()).toBe('ACTIVE');

    const other = await setup();
    expect((await other.send('Stop')).hookOutput).toBeUndefined();
    expect(other.state()).toBe('ACTIVE');
  });

  it('ignores context for a session it does not know', async () => {
    const { app } = await testServer();
    const r = (await app.inject({ method: 'POST', url: '/api/v1/telemetry/context', headers: AUTH, payload: { claudeSessionId: 'nobody', percent: 90, tokens: null, window: null, measuredAgainst: 'model' } })).json();
    expect(r).toEqual({ recorded: false, known: false, handoff: null });
  });
});
