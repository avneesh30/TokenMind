import type { HookCommonInput } from '@tokenmind/contracts';
import type { Store } from '@tokenmind/storage';
import type { IngestResult } from './ingest.ts';

export interface HookOutput {
  /** Shown to the user only (docs/capabilities.md §3). */
  systemMessage?: string;
  /** Enters model context. Only bounded memory packets, from Phase 5. Never set here. */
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
  if (!settings.startupMessage) return undefined;
  const project = store.projects.get(result.projectId);
  const session = store.sessions.get(result.projectId, result.sessionId);
  const memory = store.memory.count(result.projectId);
  const source = typeof payload.source === 'string' ? payload.source : 'startup';
  const parts = [
    'TokenMind active',
    project.displayName,
    `session #${session.sequence} (${source})`,
    `${memory} memory record${memory === 1 ? '' : 's'} stored, none injected`,
    'native mode',
  ];
  return { systemMessage: parts.join(' · ') };
}
