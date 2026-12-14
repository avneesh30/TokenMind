import { describe, expect, it } from 'vitest';
import type { DaemonClient } from '@tokenmind/core';
import { parseRef, secretCmd } from '../src/commands/secret.ts';

// A stand-in for the service: resolves the project and records what was registered. Values are made up.
function fakeClient(sent: unknown[]): DaemonClient {
  return {
    request: async (method: string, url: string, opts: { body?: unknown } = {}) => {
      if (url.startsWith('/api/v1/projects/resolve')) return { ok: true, status: 200, body: { project: { id: 'p1', displayName: 'crm', rootPath: '/w/crm' } } };
      if (method === 'POST' && url === '/api/v1/shield/register') {
        sent.push(opts.body);
        return { ok: true, status: 200, body: { projectId: 'p1', refs: [{ n: 7, kind: 'smtp_password', isNew: true }] } };
      }
      return { ok: false, status: 404, body: {} };
    },
  } as unknown as DaemonClient;
}

describe('tokenmind secret add', () => {
  it('reads the value from the terminal without showing it, and stores it for the project', async () => {
    const sent: unknown[] = [];
    const said: string[] = [];
    const code = await secretCmd(fakeClient(sent), 'add', 'smtp_password', false, (h) => said.push(h), { stdin: true, stdout: true, readHidden: async () => 'made-up-smtp-pass1 ' }, () => undefined);
    expect(code).toBe(0);
    expect(sent).toEqual([{ cwd: '/w/crm', values: [{ value: 'made-up-smtp-pass1', kind: 'smtp_password', category: 'secret' }] }]);
    expect(said.join('\n')).toContain('#7');
    expect(said.join('\n')).not.toContain('made-up');
  });

  it('refuses a pipe, a bad kind and a value too short to hide', async () => {
    const sent: unknown[] = [];
    const quiet = () => undefined;
    expect(await secretCmd(fakeClient(sent), 'add', undefined, false, quiet, { stdin: false, stdout: false }, quiet)).toBe(2);
    expect(await secretCmd(fakeClient(sent), 'add', 'Bad Kind', false, quiet, { stdin: true, stdout: true, readHidden: async () => 'x' }, quiet)).toBe(1);
    expect(await secretCmd(fakeClient(sent), 'add', undefined, false, quiet, { stdin: true, stdout: true, readHidden: async () => 'abc' }, quiet)).toBe(1);
    expect(sent).toEqual([]);
  });

  it('reads a ref from a placeholder, kind#n, #n or n', () => {
    expect([parseRef('smtp_password#7'), parseRef('#7'), parseRef('7'), parseRef('#s1'), parseRef('x')]).toEqual([7, 7, 7, null, null]);
    // Numbers of more than one digit are read whole, never split into a kind and a number.
    expect([parseRef('16'), parseRef('#16'), parseRef('db_password#12'), parseRef('aws2#30'), parseRef('⟦secret:email' + '#15⟧'), parseRef('1#6'), parseRef('abc16')]).toEqual([16, 16, 12, 30, 15, 6, null]);
  });
});
