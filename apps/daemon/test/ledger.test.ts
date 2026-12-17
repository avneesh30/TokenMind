import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH, hook, testServer } from './helpers.ts';

// A made-up transcript: two requests, one compaction between them.
const LINES = [
  { type: 'assistant', timestamp: '2026-12-17T10:00:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000, output_tokens: 30 }, content: [] } },
  { type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-17T10:01:00.000Z', compactMetadata: { trigger: 'auto' } },
  { type: 'api-request-shape', timestamp: '2026-12-17T10:01:30.000Z', shape: { system: [{ type: 'text', text: 'x'.repeat(400) }], tools: [{ name: 'mcp__maker__draw', description: 'd'.repeat(396) }] } },
  { type: 'assistant', timestamp: '2026-12-17T10:02:00.000Z', message: { id: 'm2', model: 'claude-opus-5-5', usage: { input_tokens: 5, cache_creation_input_tokens: 400, cache_read_input_tokens: 300, output_tokens: 20 }, content: [] } },
].map((l) => JSON.stringify(l)).join('\n');

const saved = process.env.CLAUDE_CONFIG_DIR;
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = saved;
});

async function withTranscript(where: 'inside' | 'outside') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-ledger-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
  const folder = where === 'inside' ? path.join(dir, 'claude', 'projects', '-w-crm') : path.join(dir, 'elsewhere');
  await mkdir(folder, { recursive: true });
  await mkdir(path.join(dir, 'claude', 'projects'), { recursive: true });
  const file = path.join(folder, 'cc-1.jsonl');
  await writeFile(file, LINES);
  const t = await testServer();
  await t.app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup', transcript_path: file }) });
  const projectId = t.store.projects.list()[0]!.id;
  const sessionId = t.store.sessions.listByProject(projectId)[0]!.id;
  return { ...t, projectId, sessionId };
}

describe('token ledger route', () => {
  it("reads the session's transcript inside Claude Code's projects folder and reports what it measured", async () => {
    const { app, projectId, sessionId } = await withTranscript('inside');
    const r = (await app.inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/ledger?projectId=${projectId}`, headers: AUTH })).json();
    expect(r.state).toBe('measured');
    expect(r.ledger.requests).toBe(2);
    expect(r.ledger.tokens).toEqual({ input: 10, cacheWrite: 500, cacheRead: 2300, output: 50 });
    expect(r.ledger.boundaries.map((b: { contextBefore: number; contextAfter: number }) => [b.contextBefore, b.contextAfter])).toEqual([[2105, 705]]);
    expect(r.notes.length).toBeGreaterThan(0);
  });

  it('never reads a path outside that folder, and says the ledger is unknown instead', async () => {
    const { app, projectId, sessionId } = await withTranscript('outside');
    const r = (await app.inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/ledger?projectId=${projectId}`, headers: AUTH })).json();
    expect(r.state).toBe('unknown');
    expect(r.ledger).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: `/api/v1/sessions/${sessionId}/ledger?projectId=${projectId}` })).statusCode).toBe(401);
  });

  it("reports the project's fixed load by source, and only from transcripts it may read", async () => {
    const inside = await withTranscript('inside');
    const r = (await inside.app.inject({ method: 'GET', url: `/api/v1/projects/${inside.projectId}/floor`, headers: AUTH })).json();
    expect(r.state).toBe('measured');
    expect(r.sessionsRead).toBe(1);
    expect(r.rows.find((x: { source: string }) => x.source === 'mcp:maker')).toMatchObject({ uses: 0, group: 'yours' });
    expect(r.unusedTokens).toBeGreaterThan(0);
    expect(r.firstRequest).toBe(2105);
    expect(r.notes.join(' ')).toContain('TokenMind changes nothing');

    const outside = await withTranscript('outside');
    const u = (await outside.app.inject({ method: 'GET', url: `/api/v1/projects/${outside.projectId}/floor`, headers: AUTH })).json();
    expect(u).toMatchObject({ state: 'unknown', rows: [], sessionsRead: 0 });
    expect(u.reason).toContain('No transcript');
    expect((await outside.app.inject({ method: 'GET', url: `/api/v1/projects/nope/floor`, headers: AUTH })).statusCode).toBe(404);
  });
});
