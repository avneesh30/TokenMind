import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { TokenMindError, type RuntimePaths } from '@tokenmind/core';
import { runDoctor } from '@tokenmind/diagnostics';
import type { Store } from '@tokenmind/storage';
import { z } from 'zod';
import { parse } from '../validate.ts';

export function registerInsightRoutes(app: FastifyInstance, store: Store, paths: RuntimePaths | undefined): void {
  app.get('/api/v1/tasks', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    store.projects.get(projectId);
    return { tasks: store.queries.tasks(projectId), source: 'Tasks are created from checkpoints (Phase 5).' };
  });

  app.get('/api/v1/checkpoints', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    store.projects.get(projectId);
    return { checkpoints: store.queries.checkpoints(projectId) };
  });

  app.get('/api/v1/models', async () => ({ models: store.queries.models(), source: 'Registry is filled from the installed Claude Code in Phase 4.' }));

  app.get('/api/v1/analytics', async (req) => {
    const q = parse(z.object({ projectId: z.string().optional(), days: z.coerce.number().int().min(1).max(365).default(14) }), req.query);
    if (q.projectId) store.projects.get(q.projectId);
    const usage = store.queries.usageSummary(q.projectId);
    return {
      days: q.days,
      events: store.queries.eventAnalytics(q.projectId, q.days),
      usage: { ...usage, status: usage.samples > 0 ? 'measured' : 'no_source' },
      // Not computed until measured usage and a baseline exist (§9, §15). Never estimated here.
      overhead: null,
      savings: null,
      methodology: 'Event and session counts are measured from stored hook events. Token usage needs a telemetry source (status line: Phase 4, OTel: Phase 7). Savings are only reported against a documented baseline.',
    };
  });

  app.post('/api/v1/integration/diagnostics', async () => {
    if (!paths) throw new TokenMindError('unavailable', 'Diagnostics need the daemon data directory', 503);
    const report = await runDoctor({ paths, claudeBinary: process.env.TOKENMIND_CLAUDE_BIN, pluginDir: fileURLToPath(new URL('../../../../plugins/claude-code/', import.meta.url)) });
    const runId = store.queries.saveHealthRun(report.results);
    return { runId, ...report };
  });

  app.get('/api/v1/diagnostics/latest', async () => ({ latest: store.queries.latestHealthRun() }));

  app.get('/api/v1/projects/:id/export', async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const project = store.projects.get(id);
    const data = { exportedAt: new Date().toISOString(), schemaVersion: store.schemaVersion(), project, tables: store.queries.exportProject(id) };
    const safe = project.displayName.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'project';
    return reply.header('content-disposition', `attachment; filename="tokenmind-${safe}.json"`).send(data);
  });
}
