import type { HookCommonInput } from '@tokenmind/contracts';
import { startupPacket } from '@tokenmind/memory';
import type { Store } from '@tokenmind/storage';
import type { IngestResult } from './ingest.ts';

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
export function startupMessage(store: Store, result: IngestResult, payload: HookCommonInput): HookOutput | undefined {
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

  if (!settings.startupMessage) return additionalContext ? { additionalContext } : undefined;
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
