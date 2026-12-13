import { describe, expect, it } from 'vitest';
import { describeCapabilities, MockAdapter, NativeClaudeCodeAdapter, UnsupportedOperationError } from '../src/index.ts';

describe('native adapter', () => {
  it('only observes, and every control operation fails with a typed error', async () => {
    const a = new NativeClaudeCodeAdapter();
    expect(describeCapabilities(a).capabilities).toMatchObject({ observeEvents: true, startSession: false, setModel: false });
    await expect(a.startSession()).rejects.toBeInstanceOf(UnsupportedOperationError);
    await expect(a.setModel()).rejects.toMatchObject({ code: 'unsupported_operation', status: 501, operation: 'setModel' });
    await expect(a.sendPrompt()).rejects.toThrow(/never sends prompts/);
  });

  it('forwards observed events to listeners', () => {
    const a = new NativeClaudeCodeAdapter();
    const seen: string[] = [];
    const off = a.onEvent((e) => seen.push(e.type));
    a.emit({ providerSessionId: 's', type: 'SessionStart', at: 't', data: {} });
    off();
    a.emit({ providerSessionId: 's', type: 'Stop', at: 't', data: {} });
    expect(seen).toEqual(['SessionStart']);
  });
});

describe('mock adapter', () => {
  it('runs a deterministic session lifecycle', async () => {
    let n = 0;
    const m = new MockAdapter({ idFactory: () => `m-${++n}` });
    const { providerSessionId } = await m.startSession({ cwd: '/w', model: 'haiku', initialContext: 'packet' });
    expect(providerSessionId).toBe('m-1');
    const r = await m.sendPrompt(providerSessionId, 'hello');
    expect(r.output).toBe('ok: hello');
    expect(r.usage?.inputTokens).toBe(2);
    await m.setModel(providerSessionId, 'sonnet');
    expect(m.sessions.get('m-1')).toMatchObject({ model: 'sonnet', initialContext: 'packet', prompts: ['hello'] });
    await m.closeSession(providerSessionId);
    await expect(m.sendPrompt(providerSessionId, 'x')).rejects.toThrow(/closed/);
  });

  it('can simulate successor start failures', async () => {
    const m = new MockAdapter({ failStarts: 1 });
    await expect(m.startSession({ cwd: '/w' })).rejects.toThrow(/start failed/);
    await expect(m.startSession({ cwd: '/w' })).resolves.toHaveProperty('providerSessionId');
  });

  it('reports disabled capabilities as unsupported', async () => {
    const m = new MockAdapter({ capabilities: { setModel: false } });
    const { providerSessionId } = await m.startSession({ cwd: '/w' });
    await expect(m.setModel(providerSessionId, 'opus')).rejects.toBeInstanceOf(UnsupportedOperationError);
  });
});
