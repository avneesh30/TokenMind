import type { FastifyInstance } from 'fastify';
import { serviceLayout, TokenMindError, type RuntimePaths } from '@tokenmind/core';
import { runDoctor } from '@tokenmind/diagnostics';
import type { Store } from '@tokenmind/storage';
import { z } from 'zod';
import { createCheckpoint, describeCheckpoint } from '../checkpoints.ts';
import { cancelHandoff, requestHandoff } from '../handoff.ts';
import { projectFloor, sessionLedger } from '../ledger.ts';
import { parse } from '../validate.ts';

export function registerInsightRoutes(app: FastifyInstance, store: Store, paths: RuntimePaths | undefined): void {
  app.get('/api/v1/tasks', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    store.projects.get(projectId);
    return { tasks: store.queries.tasks(projectId), source: 'The task list of a session comes from its checkpoints; standalone task records are not created yet.' };
  });

  // The session's token ledger and accuracy signals, read from its transcript (no model call).
  app.get('/api/v1/sessions/:id/ledger', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    return { sessionId: id, ...(await sessionLedger(store, projectId, id)) };
  });

  // A project's fixed load per request, by source, and which sources its recent sessions used.
  app.get('/api/v1/projects/:id/floor', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { limit } = parse(z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }), req.query);
    store.projects.get(id);
    return { projectId: id, ...(await projectFloor(store, id, limit)) };
  });

  app.get('/api/v1/checkpoints', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    store.projects.get(projectId);
    return { checkpoints: store.queries.checkpoints(projectId) };
  });

  // A checkpoint with its validation and the continuation packet it would give a fresh session.
  app.get('/api/v1/checkpoints/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    const c = store.checkpoints.get(projectId, id);
    if (!c) throw new TokenMindError('not_found', 'Checkpoint not found', 404);
    return describeCheckpoint(store, c);
  });

  // Build one now from recorded events and git (no model call). Used by the dashboard, CLI and panel.
  app.post('/api/v1/checkpoints', async (req, reply) => {
    const body = parse(z.object({ projectId: z.string(), sessionId: z.string() }), req.body);
    const { stored } = await createCheckpoint(store, body.projectId, body.sessionId);
    return reply.status(201).send(describeCheckpoint(store, stored));
  });

  // Handoff on request: save a checkpoint now and wait for the person's /clear; or call it off.
  app.post('/api/v1/sessions/:id/handoff', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.body);
    return requestHandoff(store, projectId, id);
  });

  app.post('/api/v1/sessions/:id/handoff/cancel', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.body);
    return cancelHandoff(store, projectId, id);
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
    const report = await runDoctor({ paths, claudeBinary: process.env.TOKENMIND_CLAUDE_BIN, pluginDir: serviceLayout().pluginDir ?? undefined });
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
