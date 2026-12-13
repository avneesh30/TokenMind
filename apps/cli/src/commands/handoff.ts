import type { DaemonClient } from '@tokenmind/core';
import { currentProject } from './project.ts';

type Out = (human: string, data: unknown) => void;

interface SessionRow {
  id: string;
  providerSessionId: string;
  sequence: number;
  state: string;
}

const NO_PROJECT = 'No attached TokenMind project contains this folder. Start Claude Code here with the plugin, or run `tokenmind attach .`.';

/** The session the command is about: the Claude Code session that ran it (plugin commands), else the project's live one. */
async function currentSession(client: DaemonClient, projectId: string): Promise<SessionRow | null> {
  const r = await client.request<{ sessions: SessionRow[] }>('GET', `/api/v1/sessions?projectId=${projectId}`);
  const sessions = r.ok ? r.body.sessions : [];
  const claude = process.env.TOKENMIND_CLAUDE_SESSION_ID;
  if (claude) {
    const own = sessions.find((s) => s.providerSessionId === claude);
    if (own) return own;
  }
  return sessions.find((s) => s.state !== 'ENDED' && s.state !== 'ARCHIVED_PREDECESSOR') ?? null;
}

interface Described {
  checkpoint: { id: string; status: string; createdAt: string };
  valid: boolean;
  invalidReason: string | null;
  payload: { objective: string; pendingSteps: string[]; relevantFiles: Array<{ path: string }> } | null;
  continuation: { text: string; tokens: number; truncated: boolean } | null;
}

function errorText(body: unknown, status: number): string {
  const msg = (body as { error?: { message?: string } } | null)?.error?.message;
  return `TokenMind: ${msg ?? `the service answered ${status}`}`;
}

/** `tokenmind checkpoint`: save one now from recorded events and git. Changes no session state. */
export async function checkpointCmd(client: DaemonClient, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out(NO_PROJECT, { project: null }), 1);
  const s = await currentSession(client, project.id);
  if (!s) return (out(`${project.displayName}: no active session to checkpoint.`, { session: null }), 1);
  const r = await client.request<Described>('POST', '/api/v1/checkpoints', { body: { projectId: project.id, sessionId: s.id } });
  if (!r.ok) return (out(errorText(r.body, r.status), r.body), 1);
  const d = r.body;
  out(
    [
      `Checkpoint ${d.checkpoint.id} saved for session #${s.sequence} (${project.displayName}).`,
      `Objective: ${d.payload?.objective ?? 'unknown'}`,
      `Pending steps: ${d.payload?.pendingSteps.length ?? 0} · files: ${d.payload?.relevantFiles.length ?? 0} · continuation ~${d.continuation?.tokens ?? 0} tokens (estimate)`,
      'Print it with `tokenmind continuation`. To continue in a fresh context, run `tokenmind handoff`, then /clear.',
    ].join('\n'),
    d,
  );
  return 0;
}

/** `tokenmind handoff [cancel]`: get the task ready for /clear, or call that off. */
export async function handoffCmd(client: DaemonClient, sub: string | undefined, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out(NO_PROJECT, { project: null }), 1);
  const s = await currentSession(client, project.id);
  if (!s) return (out(`${project.displayName}: no active session.`, { session: null }), 1);
  if (sub === 'cancel') {
    const r = await client.request<{ state: string; cancelled: boolean }>('POST', `/api/v1/sessions/${s.id}/handoff/cancel`, { body: { projectId: project.id } });
    if (!r.ok) return (out(errorText(r.body, r.status), r.body), 1);
    out(r.body.cancelled ? 'TokenMind: handoff cancelled. /clear now starts an empty session, and TokenMind does not suggest one again until context falls.' : `TokenMind: no handoff to cancel (session is ${r.body.state}).`, r.body);
    return 0;
  }
  if (sub) return (out('Usage: tokenmind handoff [cancel]', { ok: false }), 2);
  const r = await client.request<{ checkpointId: string; state: string; message: string }>('POST', `/api/v1/sessions/${s.id}/handoff`, { body: { projectId: project.id } });
  if (!r.ok) return (out(errorText(r.body, r.status), r.body), 1);
  out(r.body.message, r.body);
  return 0;
}

/** `tokenmind continuation [checkpoint-id]`: the packet a fresh session would get, to read or paste. */
export async function continuationCmd(client: DaemonClient, id: string | undefined, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out(NO_PROJECT, { project: null }), 1);
  let checkpointId = id;
  if (!checkpointId) {
    const list = await client.request<{ checkpoints: Array<{ id: string }> }>('GET', `/api/v1/checkpoints?projectId=${project.id}`);
    checkpointId = list.ok ? list.body.checkpoints[0]?.id : undefined;
    if (!checkpointId) return (out(`${project.displayName}: no checkpoint yet. Save one with \`tokenmind checkpoint\`.`, { checkpoint: null }), 1);
  }
  const r = await client.request<Described>('GET', `/api/v1/checkpoints/${encodeURIComponent(checkpointId)}?projectId=${project.id}`);
  if (!r.ok) return (out(errorText(r.body, r.status), r.body), 1);
  if (!r.body.valid || !r.body.continuation) return (out(`TokenMind: checkpoint ${checkpointId} failed validation (${r.body.invalidReason ?? 'unknown'}).`, r.body), 1);
  out(r.body.continuation.text, r.body);
  return 0;
}
