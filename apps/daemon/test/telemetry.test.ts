import { describe, expect, it } from 'vitest';
import { contextStatus, occupancyFrom } from '../src/telemetry.ts';
import { AUTH, hook, testServer } from './helpers.ts';

const snap = (over: Record<string, unknown> = {}) => ({
  session_id: 'cc-1',
  version: '2.1.345',
  model: { id: 'claude-opus-5-5' },
  context_window: { context_window_size: 200_000, used_percentage: 40, current_usage: { input_tokens: 2000, output_tokens: 500, cache_creation_input_tokens: 10_000, cache_read_input_tokens: 56_000 } },
  rate_limits: { five_hour: { used_percentage: 12, resets_at: '2026-12-13T12:00:00Z', account: 'someone@example.com' } },
  ...over,
});

describe('status line telemetry', () => {
  it('computes occupancy from the input side of current_usage, not from used_percentage', () => {
    expect(occupancyFrom(snap() as never)).toBe(34);
    expect(occupancyFrom(snap({ context_window: { context_window_size: 200_000, current_usage: null } }) as never)).toBeNull();
    expect(occupancyFrom(snap({ context_window: { current_usage: { input_tokens: 5 } } }) as never)).toBeNull();
  });

  it('marks a sample stale when hook events continued well after it', () => {
    const sample = { occupancyPercent: 30, sampledAt: '2026-12-13T10:00:00.000Z', contextWindowSize: 200_000 } as never;
    expect(contextStatus(sample, { lastEventAt: '2026-12-13T10:01:00.000Z' }).state).toBe('measured');
    expect(contextStatus(sample, { lastEventAt: '2026-12-13T10:05:00.000Z' }).state).toBe('stale');
    expect(contextStatus(null, null)).toMatchObject({ state: 'unknown', percent: null });
  });

  it('records a snapshot for a known session, renders the line and de-duplicates repeats', async () => {
    const { app, store } = await testServer();
    const unknown = (await app.inject({ method: 'POST', url: '/api/v1/telemetry/statusline', headers: AUTH, payload: snap() })).json();
    expect(unknown).toMatchObject({ known: false, recorded: false });
    expect(unknown.line).toContain('ctx 34%');

    const start = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) })).json();
    const first = (await app.inject({ method: 'POST', url: '/api/v1/telemetry/statusline', headers: AUTH, payload: snap() })).json();
    expect(first).toMatchObject({ known: true, recorded: true });
    expect(first.line).toMatch(/^TokenMind \| crm \| #1 \| ctx 34%\/80% \| ev 1 · \d+s \| native$/);
    const again = (await app.inject({ method: 'POST', url: '/api/v1/telemetry/statusline', headers: AUTH, payload: snap() })).json();
    expect(again.recorded).toBe(false);

    const ctx = (await app.inject({ method: 'GET', url: `/api/v1/sessions/${start.sessionId}/context?projectId=${start.projectId}`, headers: AUTH })).json();
    expect(ctx.context).toMatchObject({ state: 'measured', percent: 34, source: 'statusline', contextWindowSize: 200_000 });
    expect(ctx.model).toBe('claude-opus-5-5');
    // Only numbers and short codes are kept from rate_limits; free text such as an account is dropped.
    expect(ctx.rateLimits).toEqual({ five_hour: { used_percentage: 12, resets_at: '2026-12-13T12:00:00Z' } });
    expect(store.usage.latestForSession(start.projectId, start.sessionId)?.reportedPercent).toBe(40);

    const status = (await app.inject({ method: 'GET', url: '/api/v1/status', headers: AUTH })).json();
    expect(status.telemetry).toMatchObject({ contextOccupancy: '34%', state: 'measured', percent: 34 });
  });

  it('rejects a snapshot without a session id', async () => {
    const { app } = await testServer();
    expect((await app.inject({ method: 'POST', url: '/api/v1/telemetry/statusline', headers: AUTH, payload: { cwd: '/x' } })).statusCode).toBe(422);
  });
});

describe('hook client support', () => {
  it('returns a user-only startup message built from recorded data', async () => {
    const { app } = await testServer();
    const r = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) })).json();
    expect(r.hookOutput.systemMessage).toBe('TokenMind active · crm · session #1 (startup) · 0 memory records stored, none injected · native mode');
    expect(r.hookOutput.additionalContext).toBeUndefined();
    const p = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('UserPromptSubmit', { prompt: 'hi' }) })).json();
    expect(p.hookOutput).toBeUndefined();
  });

  it('honours the startupMessage setting', async () => {
    const { app } = await testServer();
    await app.inject({ method: 'PATCH', url: '/api/v1/settings', headers: AUTH, payload: { scope: 'global', patch: { startupMessage: false } } });
    const r = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) })).json();
    expect(r.hookOutput).toBeUndefined();
  });

  it('stores handler latency as the client run time plus daemon time', async () => {
    const { app, store } = await testServer();
    const r = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('PostToolUse', { tool_name: 'Read' }, { client: { name: 'tokenmind-hook', version: '0.1.0', elapsedMs: 40 } }) })).json();
    const ev = store.events.listLatest({ limit: 1 })[0]!;
    expect(r.accepted).toBe(true);
    expect(ev.handlerLatencyMs).toBeGreaterThanOrEqual(40);
  });

  it('resolves the project containing a path, by longest root', async () => {
    const { app } = await testServer();
    await app.inject({ method: 'POST', url: '/api/v1/projects', headers: AUTH, payload: { path: '/w/crm' } });
    const hit = await app.inject({ method: 'GET', url: `/api/v1/projects/resolve?path=${encodeURIComponent('/w/crm/src/a')}`, headers: AUTH });
    expect(hit.json().project.rootPath).toBe('/w/crm');
    expect((await app.inject({ method: 'GET', url: `/api/v1/projects/resolve?path=${encodeURIComponent('/w/crmx')}`, headers: AUTH })).statusCode).toBe(404);
  });

  it('records MCP decisions with redaction and lower confidence, and summarises project context', async () => {
    const { app } = await testServer();
    const s = (await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) })).json();
    const d = await app.inject({ method: 'POST', url: '/api/v1/memory/decisions', headers: AUTH, payload: { projectId: s.projectId, summary: 'Deploy key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', rationale: 'x' } });
    expect(d.statusCode).toBe(201);
    expect(d.json().record).toMatchObject({ category: 'decision', pinned: false, confidence: 0.6 });
    expect(d.json().record.summary).not.toContain('sk-ant');
    await app.inject({ method: 'POST', url: '/api/v1/memory', headers: AUTH, payload: { projectId: s.projectId, category: 'convention', summary: 'Pinned rule', pinned: true } });
    const c = (await app.inject({ method: 'GET', url: `/api/v1/projects/${s.projectId}/context`, headers: AUTH })).json();
    expect(c.sessions.active.sequence).toBe(1);
    expect(c.memory).toMatchObject({ total: 2, budgetTokens: 1500 });
    expect(c.memory.pinned.map((m: { summary: string }) => m.summary)).toEqual(['Pinned rule']);
    expect(c.context.state).toBe('unknown');
  });
});

describe('in-Claude-Code UI snapshot', () => {
  it('summarises project, session, memory, thresholds and efficiency from recorded events', async () => {
    const { app } = await testServer();
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('SessionStart', { source: 'startup' }) });
    for (let i = 0; i < 3; i++) {
      await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'src/a.ts' }, tool_response: 'same content', n: i }) });
    }
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'src/b.ts' } }) });
    // banner.png changed before each read (another answer each time): rereading a changed file is not waste
    for (const version of ['v1', 'v2', 'v3']) {
      await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'docs/banner.png' }, tool_response: version }) });
    }
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('PostToolUseFailure', { tool_name: 'Bash', error: 'exit 1' }) });
    await app.inject({ method: 'POST', url: '/api/v1/events', headers: AUTH, payload: hook('UserPromptSubmit', { prompt: 'x' }) });

    const r = await app.inject({ method: 'GET', url: `/api/v1/ui/session?claudeSessionId=cc-1&cwd=${encodeURIComponent('/w/crm/src')}`, headers: AUTH });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.project.displayName).toBe('crm');
    expect(b.session).toMatchObject({ sequence: 1, matchedBy: 'session_id', eventCount: 10 });
    expect(b.memory).toMatchObject({ total: 0, pinned: 0, injectedTokens: 0 });
    expect(b.settings).toEqual({ prepareThreshold: 70, handoffThreshold: 80, autoHandoff: false, autoCompact: false, shield: { enabled: true, categories: { secret: true, pii: true, pfi: true, phi: true }, onError: 'block', pastedRules: true, customPatterns: [] }, toolOutput: { enabled: false, thresholdChars: 8000, headChars: 2500, tailChars: 2500 } });
    expect(b.efficiency).toEqual({ toolCalls: 8, failures: 1, prompts: 1, repeatedReads: [{ file: 'src/a.ts', count: 3 }] });
    expect(b.context.state).toBe('unknown');

    const other = await app.inject({ method: 'GET', url: `/api/v1/ui/session?claudeSessionId=someone-else&cwd=${encodeURIComponent('/w/crm')}`, headers: AUTH });
    expect(other.json().session.matchedBy).toBe('latest_active');
    expect((await app.inject({ method: 'GET', url: `/api/v1/ui/session?cwd=${encodeURIComponent('/elsewhere')}`, headers: AUTH })).statusCode).toBe(404);
  });
});
