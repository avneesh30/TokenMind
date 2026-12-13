import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { AUTH, hook, testServer } from './helpers.ts';

let close: (() => Promise<unknown>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function listening() {
  const t = await testServer();
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  close = () => t.app.close();
  const port = (t.app.server.address() as { port: number }).port;
  return { ...t, port };
}

type Msg = { type: string; cursor?: number };

function collect(ws: WebSocket, until: (msgs: Msg[]) => boolean): Promise<Msg[]> {
  const msgs: Msg[] = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout; got ${JSON.stringify(msgs)}`)), 3000);
    ws.on('message', (d) => {
      msgs.push(JSON.parse(String(d)) as Msg);
      if (until(msgs)) {
        clearTimeout(timer);
        resolve(msgs);
      }
    });
  });
}

describe('WebSocket event stream', () => {
  it('replays from a cursor, then streams live events without gaps', async () => {
    const { app, port } = await listening();
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) });
    const { ticket } = (await app.inject({ method: 'POST', url: '/api/v1/ws-ticket', headers: AUTH })).json();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws?ticket=${ticket}`);
    await new Promise((r) => ws.once('open', r));
    const done = collect(ws, (m) => m.some((x) => x.type === 'hook.Stop'));
    ws.send(JSON.stringify({ type: 'subscribe', cursor: 0 }));
    await new Promise((r) => setTimeout(r, 100));
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('Stop', {}) });
    const msgs = await done;
    const types = msgs.map((m) => m.type);
    expect(types.slice(0, 4)).toEqual(['project_attached', 'session_registered', 'hook.SessionStart', 'ready']);
    expect(types.at(-1)).toBe('hook.Stop');
    const cursors = msgs.filter((m) => typeof m.cursor === 'number' && m.type !== 'ready').map((m) => m.cursor);
    expect(new Set(cursors).size).toBe(cursors.length);
    ws.close();
  });

  it('rejects a missing, wrong or reused ticket', async () => {
    const { app, port } = await listening();
    const closeCode = (url: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(url);
        ws.on('close', (code) => resolve(code));
      });
    expect(await closeCode(`ws://127.0.0.1:${port}/api/v1/ws`)).toBe(4401);
    expect(await closeCode(`ws://127.0.0.1:${port}/api/v1/ws?ticket=forged`)).toBe(4401);
    const { ticket } = (await app.inject({ method: 'POST', url: '/api/v1/ws-ticket', headers: AUTH })).json();
    const first = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws?ticket=${ticket}`);
    await new Promise((r) => first.once('open', r));
    expect(await closeCode(`ws://127.0.0.1:${port}/api/v1/ws?ticket=${ticket}`)).toBe(4401);
    first.close();
  });

  it('refuses a cross-site WebSocket origin', async () => {
    const { app, port } = await listening();
    const { ticket } = (await app.inject({ method: 'POST', url: '/api/v1/ws-ticket', headers: AUTH })).json();
    const status = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws?ticket=${ticket}`, { headers: { origin: 'https://evil.example' } });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => resolve(101));
    });
    expect(status).toBe(403);
  });
});
