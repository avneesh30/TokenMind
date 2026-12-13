import { randomUUID } from 'node:crypto';
import type { WorkspaceIdentity } from '@tokenmind/core';
import { Store } from '@tokenmind/storage';
import { buildServer } from '../src/server.ts';

export const TOKEN = 'a'.repeat(64);
export const AUTH = { authorization: `Bearer ${TOKEN}` };

export function fakeWs(cwd: string): WorkspaceIdentity {
  const root = cwd.split('/').slice(0, 3).join('/');
  return { cwd, rootPath: root, isGit: true, gitCommonDir: `${root}/.git`, isWorktree: false, repoFingerprint: `git-root:${root}`, branch: 'main', head: null };
}

export async function testServer(opts: { allowedOrigins?: string[] } = {}) {
  const store = Store.open(':memory:');
  const d = await buildServer({ store, token: TOKEN, allowedOrigins: opts.allowedOrigins, ingest: { resolveWorkspace: async (c) => fakeWs(c), rootExists: () => true } });
  return { ...d, store };
}

export function hook(hookEventName: string, payload: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return {
    eventId: randomUUID(),
    source: 'claude-code-hook',
    hookEventName,
    occurredAt: new Date().toISOString(),
    claudeCodeVersion: '2.1.345',
    payload: { session_id: 'cc-1', cwd: '/w/crm/src', transcript_path: '/t.jsonl', hook_event_name: hookEventName, ...payload },
    ...over,
  };
}
