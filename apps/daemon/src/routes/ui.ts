import type { FastifyInstance } from 'fastify';
import type { PhysicalSession } from '@tokenmind/contracts';
import { TokenMindError } from '@tokenmind/core';
import type { Store } from '@tokenmind/storage';
import { realpathSync } from 'node:fs';
import { z } from 'zod';
import { parse } from '../validate.ts';
import { contextStatus } from '../telemetry.ts';

/** Most specific attached project whose root contains `dir`. */
export function projectForPath(store: Store, dir: string) {
  let real = dir;
  try {
    real = realpathSync(dir);
  } catch {
    // keep the given path
  }
  return (
    store.projects
      .list('attached')
      .filter((pr) => real === pr.rootPath || real.startsWith(pr.rootPath.endsWith('/') ? pr.rootPath : `${pr.rootPath}/`))
      .sort((a, b) => b.rootPath.length - a.rootPath.length)[0] ?? null
  );
}

/**
 * One compact snapshot for the in-Claude-Code UI (the plugin's UI module): project, this session,
 * memory, thresholds and efficiency signals. Everything is read from recorded data.
 */
export function registerUiRoutes(app: FastifyInstance, store: Store): void {
  app.get('/api/v1/ui/session', async (req) => {
    const q = parse(z.object({ claudeSessionId: z.string().min(1).max(200).optional(), cwd: z.string().min(1).max(4096) }), req.query);
    const project = projectForPath(store, q.cwd);
    if (!project) throw new TokenMindError('not_found', 'No attached project contains this folder yet. It is attached on the first session start with the plugin.', 404);
    const settings = store.settings.resolve(project.id);
    let session: PhysicalSession | null = q.claudeSessionId ? store.sessions.findByProviderId('claude-code', q.claudeSessionId) : null;
    if (session && session.projectId !== project.id) session = null;
    const matched = session !== null;
    session ??= store.sessions.listByProject(project.id, 20).find((s) => s.state !== 'ENDED' && s.state !== 'ARCHIVED_PREDECESSOR') ?? null;
    const pinned = store.memory.list(project.id, { status: 'active', limit: 500 }).filter((r) => r.pinned).length;
    return {
      project: { id: project.id, displayName: project.displayName },
      session: session
        ? {
            id: session.id,
            sequence: session.sequence,
            state: session.state,
            startSource: session.startSource,
            eventCount: session.eventCount,
            lastEventAt: session.lastEventAt,
            matchedBy: matched ? 'session_id' : 'latest_active',
          }
        : null,
      memory: (() => {
        const t = session ? store.injections.sessionTotals(project.id, session.id) : null;
        return { total: store.memory.count(project.id), pinned, injectedTokens: t?.tokens ?? 0, injectedRecords: t?.recordIds.size ?? 0, injectedKinds: t ? [...t.kinds] : [] };
      })(),
      settings: { prepareThreshold: settings.prepareThreshold, handoffThreshold: settings.handoffThreshold, autoHandoff: settings.autoHandoff, autoCompact: settings.autoCompact, shield: settings.shield, toolOutput: settings.toolOutput },
      handoff: session
        ? (() => {
            const pending = store.checkpoints.latestPending(project.id, { sessionId: session.id });
            const restored = store.checkpoints.list(project.id, 20).find((c) => c.claimedBySessionId === session.id) ?? null;
            return {
              state: session.state,
              checkpoint: pending ? { id: pending.id, createdAt: pending.createdAt } : null,
              suggested: session.state === 'WAITING_SAFE_BOUNDARY',
              restoredFrom: restored ? { id: restored.id, createdAt: restored.createdAt } : null,
              compactionRestores: store.injections.forSession(project.id, session.id).filter((i) => i.kind === 'compaction').length,
            };
          })()
        : null,
      efficiency: session ? store.queries.sessionEfficiency(project.id, session.id) : null,
      context: session ? contextStatus(store.usage.latestForSession(project.id, session.id), session) : contextStatus(null, null),
    };
  });
}
