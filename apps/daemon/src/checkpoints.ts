import { execArgs, TokenMindError } from '@tokenmind/core';
import { buildCheckpoint, continuationPacket, verifyCheckpoint, type GitState } from '@tokenmind/memory';
import type { StoredCheckpoint, StoredEvent, Store } from '@tokenmind/storage';
import type { Checkpoint } from '@tokenmind/contracts';

const GIT_TIMEOUT_MS = 2000;
const STATUS_PATHS = 8;

/** Branch, HEAD and a short working-tree summary, read with git (argument arrays, bounded time). */
export async function gitState(root: string): Promise<GitState | null> {
  const inside = await execArgs('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { timeoutMs: GIT_TIMEOUT_MS });
  if (!inside.ok || inside.stdout !== 'true') return null;
  const [head, branch, status] = await Promise.all([
    execArgs('git', ['-C', root, 'rev-parse', 'HEAD'], { timeoutMs: GIT_TIMEOUT_MS }),
    execArgs('git', ['-C', root, 'branch', '--show-current'], { timeoutMs: GIT_TIMEOUT_MS }),
    execArgs('git', ['-C', root, 'status', '--porcelain=v1'], { timeoutMs: GIT_TIMEOUT_MS }),
  ]);
  return {
    head: head.ok && /^[0-9a-f]{7,64}$/.test(head.stdout) ? head.stdout : null,
    branch: branch.ok && branch.stdout ? branch.stdout : null,
    summary: status.ok ? workingTreeSummary(status.stdout) : null,
  };
}

export function workingTreeSummary(porcelain: string): string {
  const lines = porcelain.split('\n').filter(Boolean);
  if (lines.length === 0) return 'clean';
  const untracked = lines.filter((l) => l.startsWith('??')).length;
  // Each line is a two-letter status, a space, then the path; the first line may have lost its leading space to trimming.
  const paths = lines.map((l) => l.replace(/^[ MADRCTU?!]{1,2} /, '').trim());
  const shown = paths.slice(0, STATUS_PATHS).join(', ');
  const more = paths.length > STATUS_PATHS ? `, +${paths.length - STATUS_PATHS} more` : '';
  return `${lines.length - untracked} changed, ${untracked} untracked: ${shown}${more}`;
}

function sessionEvents(store: Store, projectId: string, sessionId: string): StoredEvent[] {
  const out: StoredEvent[] = [];
  let cursor = 0;
  for (;;) {
    const page = store.events.listAfter(cursor, { projectId, sessionId, limit: 1000 });
    out.push(...page);
    if (page.length < 1000 || out.length >= 20_000) return out;
    cursor = page[page.length - 1]!.seq;
  }
}

/** Builds and validates a checkpoint for one physical session, without storing it. */
export async function buildSessionCheckpoint(store: Store, projectId: string, sessionId: string, opts: { git?: (root: string) => Promise<GitState | null>; now?: Date } = {}): Promise<Checkpoint> {
  const project = store.projects.get(projectId);
  const session = store.sessions.get(projectId, sessionId);
  const decisions = store.memory
    .list(projectId, { category: 'decision', status: 'active', limit: 50 })
    .filter((m) => m.createdAt >= session.startedAt)
    .map((m) => m.summary);
  const checkpoint = buildCheckpoint({
    projectId,
    logicalConversationId: session.logicalConversationId,
    physicalSessionId: session.id,
    taskId: null,
    rootPath: project.rootPath,
    events: sessionEvents(store, projectId, sessionId),
    git: await (opts.git ?? gitState)(project.rootPath),
    decisions,
    now: opts.now,
  });
  const check = verifyCheckpoint(checkpoint);
  if (!check.ok) throw new TokenMindError('internal', `Checkpoint failed its own validation (${check.reason})`, 500);
  return checkpoint;
}

/** Builds, validates and stores a checkpoint for one physical session. */
export async function createCheckpoint(store: Store, projectId: string, sessionId: string, opts: { git?: (root: string) => Promise<GitState | null>; now?: Date } = {}): Promise<{ stored: StoredCheckpoint; checkpoint: Checkpoint }> {
  const checkpoint = await buildSessionCheckpoint(store, projectId, sessionId, opts);
  const session = store.sessions.get(projectId, sessionId);
  const stored = store.checkpoints.save({
    projectId,
    logicalConversationId: session.logicalConversationId,
    physicalSessionId: session.id,
    taskId: null,
    payload: checkpoint,
    checksum: checkpoint.checksum,
    createdAt: checkpoint.createdAt,
  });
  return { stored, checkpoint };
}

/** A stored checkpoint with its validation result and the continuation packet it would give. */
export function describeCheckpoint(store: Store, c: StoredCheckpoint) {
  const project = store.projects.get(c.projectId);
  const check = verifyCheckpoint(c.payload);
  const budget = store.settings.resolve(c.projectId).budgets.continuationPacketTokens;
  return {
    checkpoint: { id: c.id, status: c.status, physicalSessionId: c.physicalSessionId, logicalConversationId: c.logicalConversationId, createdAt: c.createdAt, claimedAt: c.claimedAt, claimedBySessionId: c.claimedBySessionId },
    valid: check.ok && check.checkpoint.checksum === c.checksum,
    invalidReason: check.ok ? (check.checkpoint.checksum === c.checksum ? null : 'checksum') : check.reason,
    payload: check.ok ? check.checkpoint : null,
    continuation: check.ok ? continuationPacket(check.checkpoint, { projectName: project.displayName, budgetTokens: budget }) : null,
  };
}
