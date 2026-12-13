import type { HookCommonInput, PhysicalSession, Project } from '@tokenmind/contracts';
import { continuationPacket, memoryLine, startupPacket, type GitState } from '@tokenmind/memory';
import type { Store } from '@tokenmind/storage';
import { buildSessionCheckpoint, describeCheckpoint } from './checkpoints.ts';
import type { IngestResult } from './ingest.ts';

/** Below this many tokens left under the session cap, nothing more is injected. */
const MIN_PACKET_TOKENS = 200;
const PINNED_LINES = 8;

/** Pinned project memory (conventions and the like) a continuation carries, newest first. */
function pinnedLines(store: Store, projectId: string): string[] {
  return store.memory
    .list(projectId, { status: 'active', limit: 200 })
    .filter((m) => m.pinned)
    .slice(0, PINNED_LINES)
    .map(memoryLine);
}

type Restored = { kind: 'continuation' | 'compaction'; tokens: number; note: string } | { kind: 'failed'; note: string };

/**
 * SessionStart `clear` of a successor: claim the predecessor's checkpoint once (a lease: a second claim
 * fails), give the new session its continuation packet, and move the predecessor to ARCHIVED_PREDECESSOR.
 */
function restoreSuccessor(store: Store, project: Project, session: PhysicalSession, eventId: string, budget: number): Restored | null {
  if (session.state !== 'ACTIVE_SUCCESSOR' || !session.parentSessionId) return null;
  const pred = store.sessions.get(project.id, session.parentSessionId);
  const pending = store.checkpoints.latestPending(project.id, { sessionId: pred.id });
  const fail = (note: string): Restored => {
    store.sessions.applyTransition(project.id, pred.id, 'SUCCESSOR_FAILED', `${eventId}:successor_failed`, note);
    store.sessions.applyTransition(project.id, session.id, 'CONTINUATION_CONFIRMED', `${eventId}:no_continuation`, note);
    return { kind: 'failed', note };
  };
  if (!pending) return fail('no pending checkpoint');
  const d = describeCheckpoint(store, pending);
  if (!d.valid || !d.payload) {
    store.checkpoints.markInvalid(project.id, pending.id);
    return fail(`checkpoint failed validation (${d.invalidReason ?? 'unknown'})`);
  }
  if (!store.checkpoints.claim(project.id, pending.id, session.id, new Date().toISOString())) return fail('checkpoint already claimed');
  store.sessions.applyTransition(project.id, pred.id, 'SUCCESSOR_STARTED', `${eventId}:successor_started`, `successor ${session.id}`);
  const packet = continuationPacket(d.payload, { projectName: project.displayName, budgetTokens: budget, mode: 'handoff', pinned: pinnedLines(store, project.id) });
  store.injections.record({ projectId: project.id, sessionId: session.id, eventId, kind: 'continuation', tokensEstimate: packet.tokens, recordIds: [] });
  store.sessions.applyTransition(project.id, pred.id, 'RESTORE_CONFIRMED', `${eventId}:restored`, `checkpoint ${pending.id} injected`);
  return { kind: 'continuation', tokens: packet.tokens, note: packet.text };
}

export interface HookOutput {
  /** Shown to the user only (docs/capabilities.md §3). */
  systemMessage?: string;
  /** Enters model context: only a bounded memory packet, recorded in `injections` (§9). */
  additionalContext?: string;
}

/**
 * Startup confirmation built from what the daemon just recorded: project, session number,
 * stored memory, and the mode. Nothing is assumed or hardcoded.
 */
export async function startupMessage(
  store: Store,
  result: IngestResult,
  payload: HookCommonInput,
  opts: { git?: (root: string) => Promise<GitState | null> } = {},
): Promise<HookOutput | undefined> {
  if (!result.accepted) {
    if (result.reason === 'project_detached') return { systemMessage: 'TokenMind: this project is detached, so nothing is recorded. Re-attach it in the dashboard or with `tokenmind attach`.' };
    return undefined;
  }
  if (!result.projectId || !result.sessionId) return undefined;
  const settings = store.settings.resolve(result.projectId);
  const project = store.projects.get(result.projectId);
  const session = store.sessions.get(result.projectId, result.sessionId);
  const source = typeof payload.source === 'string' ? payload.source : 'startup';

  // Startup memory: fresh starts and resumes only. `clear` and `compact` get their own packets.
  let injected: { records: number; tokens: number } | null = null;
  let additionalContext: string | undefined;
  if (!result.duplicate && settings.memory.startupInjection && (source === 'startup' || source === 'resume')) {
    const packet = startupPacket(store, {
      projectId: project.id,
      sessionId: session.id,
      projectName: project.displayName,
      query: [project.displayName, session.branch ?? ''].join(' '),
      budgetTokens: settings.budgets.startupMemoryTokens,
      sessionCapTokens: settings.budgets.sessionInjectionCapTokens,
    });
    if (packet) {
      store.injections.record({ projectId: project.id, sessionId: session.id, eventId: result.eventId, kind: 'startup_memory', tokensEstimate: packet.tokens, recordIds: packet.recordIds });
      injected = { records: packet.recordIds.length, tokens: packet.tokens };
      additionalContext = packet.text;
    }
  }

  // Continuation: the successor of a /clear handoff, or the same session after compaction.
  let restored: Restored | null = null;
  if (!result.duplicate && (source === 'clear' || (source === 'compact' && settings.memory.compactionRestore))) {
    // The cap is per context window. A /clear successor starts empty, and compaction summarizes away whatever
    // TokenMind injected before it, so a compaction restore starts a new window too; a fresh window never
    // carries the old one's injections.
    const used = source === 'compact' ? 0 : store.injections.sessionTotals(project.id, session.id).tokens;
    const budget = Math.min(settings.budgets.continuationPacketTokens, settings.budgets.sessionInjectionCapTokens - used);
    if (source === 'clear') {
      restored = budget >= MIN_PACKET_TOKENS ? restoreSuccessor(store, project, session, result.eventId, budget) : null;
    } else if (budget >= MIN_PACKET_TOKENS && session.eventCount > 1) {
      try {
        const c = await buildSessionCheckpoint(store, project.id, session.id, { git: opts.git });
        const packet = continuationPacket(c, { projectName: project.displayName, budgetTokens: budget, mode: 'compaction', pinned: pinnedLines(store, project.id) });
        store.injections.record({ projectId: project.id, sessionId: session.id, eventId: result.eventId, kind: 'compaction', tokensEstimate: packet.tokens, recordIds: [] });
        restored = { kind: 'compaction', tokens: packet.tokens, note: packet.text };
      } catch {
        restored = null;
      }
    }
    if (restored && restored.kind !== 'failed') additionalContext = restored.note;
  }

  if (restored?.kind === 'failed') {
    const text = `TokenMind: could not continue the previous session (${restored.note}); nothing was injected. Its checkpoint is in the dashboard.`;
    return additionalContext ? { systemMessage: text, additionalContext } : { systemMessage: text };
  }
  if (!settings.startupMessage) return additionalContext ? { additionalContext } : undefined;
  if (restored) {
    const pred = restored.kind === 'continuation' && session.parentSessionId ? store.sessions.get(project.id, session.parentSessionId) : null;
    const text =
      restored.kind === 'continuation'
        ? `TokenMind: continued from the checkpoint of session #${pred?.sequence ?? '?'} · ~${restored.tokens} tokens injected (estimate) · ${project.displayName}`
        : `TokenMind: after compaction, re-injected a summary of this session · ~${restored.tokens} tokens (estimate)`;
    return { systemMessage: text, additionalContext: restored.note };
  }
  const memory = store.memory.count(result.projectId);
  const parts = [
    'TokenMind active',
    project.displayName,
    `session #${session.sequence} (${source})`,
    injected
      ? `${memory} memory record${memory === 1 ? '' : 's'} stored, ${injected.records} injected (~${injected.tokens} tokens, estimate)`
      : `${memory} memory record${memory === 1 ? '' : 's'} stored, none injected`,
    'native mode',
  ];
  return additionalContext ? { systemMessage: parts.join(' · '), additionalContext } : { systemMessage: parts.join(' · ') };
}
