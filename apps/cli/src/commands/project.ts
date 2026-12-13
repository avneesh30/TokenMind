import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { DaemonClient, RuntimePaths } from '@tokenmind/core';

type Out = (human: string, data: unknown) => void;

interface ProjectRef {
  id: string;
  displayName: string;
  rootPath: string;
}

/**
 * The folder the user ran the command in. `pnpm tokenmind …` runs with the TokenMind folder as the
 * working directory and passes the original one in INIT_CWD.
 */
export function invocationDir(): string {
  return process.env.INIT_CWD || process.cwd();
}

/** The attached project containing the working directory (or the folder Claude Code reports). */
export async function currentProject(client: DaemonClient): Promise<ProjectRef | null> {
  const dir = process.env.TOKENMIND_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || invocationDir();
  const r = await client.request<{ project?: ProjectRef }>('GET', `/api/v1/projects/resolve?path=${encodeURIComponent(dir)}`);
  return r.ok && r.body.project ? r.body.project : null;
}

const NO_PROJECT = 'No attached TokenMind project contains this folder. Start Claude Code here with the plugin, or run `tokenmind attach .`.';

function ago(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86_400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86_400)}d ago`;
}

interface Session {
  id: string;
  sequence: number;
  state: string;
  model: string | null;
  startSource: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  eventCount: number;
  lastEventAt: string | null;
}

export async function contextCmd(client: DaemonClient, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out(NO_PROJECT, { project: null }), 1);
  const sessions = await client.request<{ sessions: Session[] }>('GET', `/api/v1/sessions?projectId=${project.id}`);
  const s = sessions.body.sessions.find((x) => x.state !== 'ENDED');
  if (!s) return (out(`${project.displayName}: no active session.`, { project, session: null }), 0);
  const r = await client.request<{ context: { state: string; percent: number | null; sampledAt: string | null; contextWindowSize: number | null; reason: string }; rateLimits: unknown; model: string | null }>(
    'GET',
    `/api/v1/sessions/${s.id}/context?projectId=${project.id}`,
  );
  const c = r.body.context;
  const lines = [
    `${project.displayName} · session #${s.sequence} · ${r.body.model ?? 'model unknown'}`,
    c.percent === null
      ? `Context: unknown (${c.reason})`
      : `Context: ${c.percent}% of ${c.contextWindowSize?.toLocaleString('en-US') ?? '?'} tokens · ${c.state} · status line ${ago(c.sampledAt)}`,
  ];
  if (r.body.rateLimits) lines.push(`Rate limits (reported by Claude Code): ${JSON.stringify(r.body.rateLimits)}`);
  out(lines.join('\n'), { project, session: s, ...r.body });
  return 0;
}

export async function sessionsCmd(client: DaemonClient, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out(NO_PROJECT, { project: null }), 1);
  const r = await client.request<{ sessions: Session[] }>('GET', `/api/v1/sessions?projectId=${project.id}`);
  const rows = r.body.sessions.slice(0, 10).map(
    (s) => `  #${s.sequence}  ${s.state.padEnd(9)} ${(s.model ?? '?').padEnd(22)} ${s.startSource ?? '?'} → ${s.endReason ?? (s.endedAt ? 'ended' : 'open')}  ev ${s.eventCount}  last ${ago(s.lastEventAt)}`,
  );
  out(rows.length ? [`${project.displayName}: last ${rows.length} sessions`, ...rows].join('\n') : `${project.displayName}: no sessions yet.`, { project, sessions: r.body.sessions.slice(0, 10) });
  return 0;
}

export async function logsCmd(client: DaemonClient, paths: RuntimePaths, out: Out): Promise<number> {
  const project = await currentProject(client);
  const r = await client.request<{ events: Array<{ seq: number; type: string; hookEventName: string | null; receivedAt: string; handlerLatencyMs: number | null }> }>(
    'GET',
    `/api/v1/events?order=desc&limit=15${project ? `&projectId=${project.id}` : ''}`,
  );
  let errors: Array<{ at: string; hook: string; error: string }> = [];
  try {
    const text = await readFile(path.join(paths.logsDir, 'hook-errors.log'), 'utf8');
    errors = text
      .trim()
      .split('\n')
      .slice(-5)
      .map((l) => JSON.parse(l) as { at: string; hook: string; error: string });
  } catch {
    // no hook errors logged
  }
  const lines = [`Recent events${project ? ` (${project.displayName})` : ''}:`];
  for (const e of r.body.events) lines.push(`  ${ago(e.receivedAt).padEnd(8)} ${(e.hookEventName ?? e.type).padEnd(20)} ${e.handlerLatencyMs === null ? '' : `${Math.round(e.handlerLatencyMs)}ms`}`);
  if (r.body.events.length === 0) lines.push('  none');
  lines.push(errors.length ? 'Recent hook errors:' : 'Hook errors: none logged');
  for (const e of errors) lines.push(`  ${ago(e.at).padEnd(8)} ${e.hook.padEnd(20)} ${e.error}`);
  out(lines.join('\n'), { project, events: r.body.events, hookErrors: errors });
  return 0;
}

export async function memoryCmd(client: DaemonClient, sub: string | undefined, query: string, out: Out): Promise<number> {
  if (sub !== 'search' || !query.trim()) return (console.error('Usage: tokenmind memory search <words>'), 2);
  const project = await currentProject(client);
  if (!project) return (out(NO_PROJECT, { project: null }), 1);
  const r = await client.request<{ results: Array<{ id: string; category: string; summary: string; estimatedTokens: number; pinned: boolean }>; preview: { includedIds: string[]; budgetTokens: number; estimatedTokens: number } }>(
    'POST',
    '/api/v1/memory/search',
    { body: { projectId: project.id, query: query.slice(0, 500), limit: 10 } },
  );
  if (!r.ok) return (out(`memory search failed (HTTP ${r.status})`, r.body), 1);
  const rows = r.body.results.map((m) => `  ${m.pinned ? '*' : ' '} [${m.category}] ${m.summary.slice(0, 140)}  (~${m.estimatedTokens} tok)`);
  out(
    rows.length
      ? [`${project.displayName}: ${rows.length} match${rows.length === 1 ? '' : 'es'} (estimated tokens; ${r.body.preview.includedIds.length} fit the ${r.body.preview.budgetTokens}-token startup budget)`, ...rows].join('\n')
      : `${project.displayName}: no memory matches "${query.slice(0, 60)}".`,
    { project, ...r.body },
  );
  return 0;
}
