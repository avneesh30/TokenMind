import { describe, expect, it } from 'vitest';
import { AUTH, hook, testServer } from './helpers.ts';
import { handoffMessage } from '../src/handoff.ts';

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
    expect(stop.hookOutput.systemMessage).toMatch(/^TokenMind: context at 83% \(handoff at 80%\)\. A checkpoint of this task is saved\. Nothing to do: when Claude Code compacts, TokenMind gives the session its task back\. For a fully fresh context instead, run \/clear\.$/);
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
    expect(r.handoff.message).toContain('run /clear');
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

  it('with auto compact on, the 80% line says TokenMind compacts when the turn ends', () => {
    expect(handoffMessage(84.4, 80, true)).toBe('TokenMind: context at 84% (auto compact at 80%). A checkpoint of this task is saved. TokenMind compacts the conversation when this turn ends and gives the session its task back. Nothing to do.');
    expect(handoffMessage(84.4, 80)).toMatch(/^TokenMind: context at 84% \(handoff at 80%\)\. .* run \/clear\.$/);
  });

  it('ignores context for a session it does not know', async () => {
    const { app } = await testServer();
    const r = (await app.inject({ method: 'POST', url: '/api/v1/telemetry/context', headers: AUTH, payload: { claudeSessionId: 'nobody', percent: 90, tokens: null, window: null, measuredAgainst: 'model' } })).json();
    expect(r).toEqual({ recorded: false, known: false, handoff: null });
  });
});

describe('/clear handoff', () => {
  it('hands the checkpoint to the /clear successor once, in the same conversation, and archives the predecessor', async () => {
    const { send, context, store, start } = await setup();
    await send('UserPromptSubmit', { prompt: 'go' });
    await context(84);
    expect((await send('Stop')).hookOutput.systemMessage).toContain('run /clear');

    await send('SessionEnd', { reason: 'clear' });
    const pred = store.sessions.get(start.projectId, start.sessionId);
    expect(pred.state).toBe('STARTING_SUCCESSOR');

    const next = await send('SessionStart', { session_id: 'cc-2', source: 'clear' });
    const succ = store.sessions.get(next.projectId, next.sessionId);
    expect(succ).toMatchObject({ state: 'ACTIVE_SUCCESSOR', parentSessionId: pred.id, logicalConversationId: pred.logicalConversationId, sequence: pred.sequence + 1 });
    expect(next.hookOutput.additionalContext).toMatch(/^<tokenmind-continuation kind="handoff" project="crm"/);
    expect(next.hookOutput.additionalContext).toContain('Objective: Ship the export');
    expect(next.hookOutput.systemMessage).toMatch(/^TokenMind: continued from the checkpoint of session #\d+ · ~\d+ tokens injected \(estimate\) · crm$/);
    expect(store.sessions.get(start.projectId, pred.id).state).toBe('ARCHIVED_PREDECESSOR');
    const ck = store.checkpoints.list(start.projectId, 5)[0]!;
    expect(ck).toMatchObject({ status: 'claimed', claimedBySessionId: succ.id });
    expect(store.injections.forSession(start.projectId, succ.id).map((i) => i.kind)).toEqual(['continuation']);

    // A repeated delivery injects nothing more; the first prompt confirms the continuation.
    expect((await send('SessionStart', { session_id: 'cc-2', source: 'clear' })).hookOutput?.additionalContext).toBeUndefined();
    await send('UserPromptSubmit', { session_id: 'cc-2', prompt: 'carry on' });
    expect(store.sessions.get(start.projectId, succ.id).state).toBe('ACTIVE');
    expect(store.injections.forSession(start.projectId, succ.id)).toHaveLength(1);
  });

  it('a plain /clear with no checkpoint ends the session and starts a new conversation with nothing injected', async () => {
    const { send, store, start } = await setup();
    await send('SessionEnd', { reason: 'clear' });
    expect(store.sessions.get(start.projectId, start.sessionId).state).toBe('ENDED');
    const next = await send('SessionStart', { session_id: 'cc-2', source: 'clear' });
    const succ = store.sessions.get(next.projectId, next.sessionId);
    expect(succ.state).toBe('ACTIVE');
    expect(succ.logicalConversationId).not.toBe(store.sessions.get(start.projectId, start.sessionId).logicalConversationId);
    expect(next.hookOutput?.additionalContext).toBeUndefined();
  });

  it('a damaged checkpoint is not injected: the person is told, and the predecessor needs recovery', async () => {
    const { send, context, store, start } = await setup();
    await send('UserPromptSubmit', { prompt: 'go' });
    await context(84);
    await send('Stop');
    store.db.run("UPDATE checkpoints SET checksum = 'tampered' WHERE project_id = $p", { p: start.projectId });
    await send('SessionEnd', { reason: 'clear' });
    const next = await send('SessionStart', { session_id: 'cc-2', source: 'clear' });
    expect(next.hookOutput.additionalContext).toBeUndefined();
    expect(next.hookOutput.systemMessage).toMatch(/could not continue the previous session \(checkpoint failed validation \(checksum\)\); nothing was injected/);
    expect(store.sessions.get(start.projectId, start.sessionId).state).toBe('RECOVERY_REQUIRED');
    expect(store.checkpoints.list(start.projectId, 5)[0]!.status).toBe('invalid');
    expect(store.sessions.get(next.projectId, next.sessionId).state).toBe('ACTIVE');
  });

  it('after compaction the same session gets a bounded summary of itself, recorded as compaction', async () => {
    const { send, store, start } = await setup();
    const r = await send('SessionStart', { source: 'compact' });
    expect(r.hookOutput.additionalContext).toMatch(/^<tokenmind-continuation kind="compaction" project="crm"/);
    expect(r.hookOutput.additionalContext).toContain('Objective: Ship the export');
    expect(r.hookOutput.systemMessage).toMatch(/^TokenMind: after compaction, re-injected a summary of this session · ~\d+ tokens \(estimate\)$/);
    expect(store.injections.forSession(start.projectId, start.sessionId).map((i) => i.kind)).toContain('compaction');
    expect(store.checkpoints.list(start.projectId, 5)).toHaveLength(0);
  });
});

describe('handoff on request', () => {
  it('saves a checkpoint and waits for /clear at any context level; a cancel calls it off until context falls', async () => {
    const { app, send, context, state, store, start } = await setup();
    const post = async (url: string) => (await app.inject({ method: 'POST', url, headers: AUTH, payload: { projectId: start.projectId } })).json();
    await context(30);
    const r = await post(`/api/v1/sessions/${start.sessionId}/handoff`);
    expect(r).toMatchObject({ state: 'WAITING_SAFE_BOUNDARY', message: expect.stringContaining('Run /clear') });
    expect(store.checkpoints.get(start.projectId, r.checkpointId)?.status).toBe('pending');

    expect(await post(`/api/v1/sessions/${start.sessionId}/handoff/cancel`)).toEqual({ state: 'ACTIVE', cancelled: true });
    expect(store.checkpoints.get(start.projectId, r.checkpointId)?.status).toBe('superseded');

    // Cancelled at 75%: no new prepare while context stays high; armed again once it fell below 70 - 5.
    await send('UserPromptSubmit', { prompt: 'a' });
    await context(75);
    await send('Stop');
    expect(state()).toBe('ACTIVE');
    await send('UserPromptSubmit', { prompt: 'b' });
    await context(50);
    await send('Stop');
    await send('UserPromptSubmit', { prompt: 'c' });
    await context(72);
    await send('Stop');
    expect(state()).toBe('CHECKPOINT_READY');

    // A cancelled handoff is not continued by /clear.
    await post(`/api/v1/sessions/${start.sessionId}/handoff/cancel`);
    await send('SessionEnd', { reason: 'clear' });
    expect(state()).toBe('ENDED');
  });
});

describe('task restore after compaction', () => {
  it('restores after every compaction of a long session, with pinned memory, and counts the restores', async () => {
    const { send, store, start, ui } = await setup();
    store.memory.create({ projectId: start.projectId, category: 'convention', summary: 'Use pnpm, never npm', body: 'workspace rule', pinned: true });
    store.memory.create({ projectId: start.projectId, category: 'convention', summary: 'Not pinned, not carried', body: 'x' });
    // A big earlier injection in the same session: the old per-session cap would have stopped the restores.
    store.injections.record({ projectId: start.projectId, sessionId: start.sessionId, kind: 'startup_memory', tokensEstimate: 3900, recordIds: [] });
    for (let i = 1; i <= 3; i++) {
      const r = await send('SessionStart', { source: 'compact', compaction_round: i });
      expect(r.hookOutput.additionalContext, `compaction ${i}`).toMatch(/^<tokenmind-continuation kind="compaction"/);
      expect(r.hookOutput.additionalContext).toContain('Pinned project memory:\n- [convention, pinned] Use pnpm, never npm');
      expect(r.hookOutput.additionalContext).not.toContain('Not pinned');
    }
    expect(store.injections.forSession(start.projectId, start.sessionId).filter((i) => i.kind === 'compaction')).toHaveLength(3);
    expect((await ui()).handoff).toMatchObject({ compactionRestores: 3 });
  });

  it('injects nothing after compaction when the person turned task restore off', async () => {
    const { app, send, store, start } = await setup();
    await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: AUTH, payload: { projectId: start.projectId, patch: { memory: { compactionRestore: false } } } });
    const r = await send('SessionStart', { source: 'compact' });
    expect(r.hookOutput?.additionalContext).toBeUndefined();
    expect(store.injections.forSession(start.projectId, start.sessionId).filter((i) => i.kind === 'compaction')).toHaveLength(0);
  });
});
