import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DaemonClient, RuntimePaths } from '@tokenmind/core';
import { DEMO_MARKER } from '@tokenmind/core';

/**
 * Sample data for demo mode. It is written only into the separate demo data directory (marked with
 * a DEMO file, so the dashboard shows a banner) and always goes through the public API, exactly like
 * the plugin will. It never touches the real database.
 */
export async function prepareDemoDir(paths: RuntimePaths): Promise<string> {
  await mkdir(paths.dataDir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(paths.dataDir, DEMO_MARKER), 'This directory holds TokenMind demo data only.\n', { mode: 0o600 });
  const project = path.join(paths.dataDir, 'sample-project');
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'README.md'), '# Sample project for the TokenMind demo\n');
  return project;
}

export async function seedDemo(client: DaemonClient, projectDir: string): Promise<{ events: number; memory: number; skipped: boolean }> {
  const existing = await client.request<{ projects: unknown[] }>('GET', '/api/v1/projects');
  if (existing.ok && existing.body.projects.length > 0) return { events: 0, memory: 0, skipped: true };

  const t0 = Date.now() - 3 * 3600_000;
  let n = 0;
  const send = async (hookEventName: string, sessionId: string, minute: number, payload: Record<string, unknown>) => {
    const r = await client.request('POST', '/api/v1/events', {
      body: {
        eventId: randomUUID(),
        source: 'claude-code-hook',
        hookEventName,
        occurredAt: new Date(t0 + minute * 60_000).toISOString(),
        claudeCodeVersion: 'demo',
        payload: { session_id: sessionId, cwd: projectDir, hook_event_name: hookEventName, ...payload },
      },
    });
    if (!r.ok) throw new Error(`demo event rejected: HTTP ${r.status}`);
    n += 1;
  };

  const s1 = `demo-${randomUUID()}`;
  await send('SessionStart', s1, 0, { source: 'startup', model: 'demo-standard-model' });
  await send('UserPromptSubmit', s1, 1, { prompt: 'Add input validation to the signup form', prompt_id: 'p1' });
  await send('PostToolUse', s1, 2, { tool_name: 'Read', tool_input: { file_path: 'src/signup.ts' } });
  await send('PostToolUse', s1, 4, { tool_name: 'Edit', tool_input: { file_path: 'src/signup.ts' } });
  await send('PostToolUseFailure', s1, 6, { tool_name: 'Bash', tool_input: { command: 'pnpm test' }, error: 'Demo: 1 test failed' });
  await send('PostToolUse', s1, 9, { tool_name: 'Bash', tool_input: { command: 'pnpm test' } });
  await send('Stop', s1, 10, { stop_hook_active: false });
  await send('PreCompact', s1, 40, { trigger: 'auto' });
  await send('SessionEnd', s1, 55, { reason: 'clear' });

  const s2 = `demo-${randomUUID()}`;
  await send('SessionStart', s2, 56, { source: 'clear', model: 'demo-standard-model' });
  await send('UserPromptSubmit', s2, 57, { prompt: 'Continue: write the docs for validation', prompt_id: 'p2' });
  await send('PostToolUse', s2, 58, { tool_name: 'Write', tool_input: { file_path: 'docs/validation.md' } });
  await send('Stop', s2, 60, { stop_hook_active: false });
  // A sample status-line snapshot, so the demo shows a measured context bar (demo data only).
  await client.request('POST', '/api/v1/telemetry/statusline', {
    body: { session_id: s2, version: 'demo', model: { id: 'demo-standard-model' }, context_window: { context_window_size: 200_000, current_usage: { input_tokens: 6_000, cache_creation_input_tokens: 12_000, cache_read_input_tokens: 66_000, output_tokens: 1_500 } } },
  });

  const projects = await client.request<{ projects: Array<{ id: string }> }>('GET', '/api/v1/projects');
  const projectId = projects.body.projects[0]!.id;
  const memory: Array<[string, string, string, boolean]> = [
    ['architecture', 'Demo: API handlers live in src/api, one file per resource', 'Sample record for the demo.', true],
    ['convention', 'Demo: validate every request body with Zod', 'Sample record for the demo.', false],
    ['decision', 'Demo: signup errors are shown inline, not as toasts', 'Sample record for the demo.', false],
    ['error_solution', 'Demo: flaky signup test fixed by awaiting the form reset', 'Sample record for the demo.', false],
  ];
  for (const [category, summary, body, pinned] of memory) {
    await client.request('POST', '/api/v1/memory', { body: { projectId, category, summary, body, pinned } });
  }
  return { events: n, memory: memory.length, skipped: false };
}
