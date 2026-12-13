import { describe, expect, it } from 'vitest';
import { always, memStore, ws } from './helpers.ts';

function setup() {
  const s = memStore();
  const p = s.projects.upsertFromWorkspace(ws('/w/p'), always).project;
  const c = s.conversations.create(p.id, 'conv');
  const reg = (providerSessionId: string) =>
    s.sessions.register({
      projectId: p.id, logicalConversationId: c.id, provider: 'claude-code', providerSessionId,
      mode: 'native', startSource: 'startup', model: 'sonnet', branch: 'main', worktreePath: null,
    });
  return { s, p, c, reg };
}

describe('sessions', () => {
  it('registers idempotently and numbers sessions within a conversation', () => {
    const { reg } = setup();
    const a = reg('s-1');
    const again = reg('s-1');
    const b = reg('s-2');
    expect(a.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.session.id).toBe(a.session.id);
    expect(b.session.sequence).toBe(2);
  });

  it('applies transitions once per transition id and records history', () => {
    const { s, p, reg } = setup();
    const { session } = reg('s-1');
    const first = s.sessions.applyTransition(p.id, session.id, 'PREPARE', 't-1', 'threshold');
    const replay = s.sessions.applyTransition(p.id, session.id, 'PREPARE', 't-1', 'threshold');
    expect(first).toMatchObject({ applied: true, from: 'ACTIVE', to: 'PREPARING' });
    expect(replay.applied).toBe(false);
    expect(replay.session.state).toBe('PREPARING');
    expect(s.sessions.transitions(p.id, session.id)).toHaveLength(1);
  });

  it('rejects an invalid transition without changing state', () => {
    const { s, p, reg } = setup();
    const { session } = reg('s-1');
    expect(() => s.sessions.applyTransition(p.id, session.id, 'RESTORE_CONFIRMED', 't-x')).toThrow(/not allowed/);
    expect(s.sessions.get(p.id, session.id).state).toBe('ACTIVE');
  });

  it('ends a session and reactivates it on resume', () => {
    const { s, p, reg } = setup();
    const { session } = reg('s-1');
    const ended = s.sessions.markEnded(p.id, session.id, 'prompt_input_exit', 'end-1');
    expect(ended.session).toMatchObject({ state: 'ENDED', endReason: 'prompt_input_exit' });
    expect(reg('s-1').session.state).toBe('ACTIVE');
  });
});

describe('events', () => {
  it('stores an event once even when delivered twice', () => {
    const { s, p } = setup();
    const e = { id: 'e1', dedupeKey: 'k1', projectId: p.id, sessionId: null, type: 'hook', hookEventName: 'Stop', occurredAt: 't', receivedAt: 't', claudeCodeVersion: null, payload: { a: 1 } };
    const first = s.events.insert(e);
    const sameId = s.events.insert(e);
    const sameKey = s.events.insert({ ...e, id: 'e2' });
    expect(first.inserted).toBe(true);
    expect(sameId).toMatchObject({ inserted: false, event: { id: 'e1' } });
    expect(sameKey).toMatchObject({ inserted: false, event: { id: 'e1' } });
    expect(s.events.latestSeq()).toBe(first.event.seq);
  });

  it('pages by cursor in order', () => {
    const { s, p } = setup();
    for (let i = 1; i <= 5; i++) {
      s.events.insert({ id: `e${i}`, dedupeKey: `k${i}`, projectId: p.id, sessionId: null, type: 'hook', hookEventName: 'Stop', occurredAt: 't', receivedAt: 't', claudeCodeVersion: null, payload: {} });
    }
    const page1 = s.events.listAfter(0, { limit: 2 });
    const page2 = s.events.listAfter(page1[1]!.seq, { limit: 10 });
    expect(page1.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(page2.map((e) => e.id)).toEqual(['e3', 'e4', 'e5']);
  });
});
