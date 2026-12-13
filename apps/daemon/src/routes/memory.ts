import type { FastifyInstance } from 'fastify';
import { estimateTokens, packWithinBudget, redactString, TOKEN_ESTIMATE_METHOD } from '@tokenmind/core';
import { MEMORY_CATEGORIES, type Store } from '@tokenmind/storage';
import { z } from 'zod';
import { parse } from '../validate.ts';

const Category = z.enum(MEMORY_CATEGORIES);
const Status = z.enum(['active', 'invalidated', 'superseded']);
const recordText = (r: { summary: string; body: string }) => `${r.summary}\n${r.body}`;

export function registerMemoryRoutes(app: FastifyInstance, store: Store): void {
  app.get('/api/v1/memory', async (req) => {
    const q = parse(
      z.object({ projectId: z.string(), category: Category.optional(), status: Status.optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }),
      req.query,
    );
    store.projects.get(q.projectId);
    const records = store.memory.list(q.projectId, q).map((r) => ({ ...r, estimatedTokens: estimateTokens(recordText(r)) }));
    return { records, total: store.memory.count(q.projectId), tokenMethod: TOKEN_ESTIMATE_METHOD };
  });

  app.get('/api/v1/memory/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    const record = store.memory.get(projectId, id);
    const sources = store.db.all('SELECT session_id, event_id, file_path, created_at FROM memory_sources WHERE memory_id = $m AND project_id = $p', { m: id, p: projectId });
    return { record: { ...record, estimatedTokens: estimateTokens(recordText(record)) }, sources };
  });

  app.post('/api/v1/memory', async (req, reply) => {
    const body = parse(
      z.object({ projectId: z.string(), category: Category, summary: z.string().min(1).max(500), body: z.string().max(20_000).default(''), pinned: z.boolean().default(false) }),
      req.body,
    );
    store.projects.get(body.projectId);
    // Manually written by the user, so confidence is full and the scope is the project.
    return reply.status(201).send({ record: store.memory.create({ ...body, confidence: 1 }) });
  });

  app.patch('/api/v1/memory/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const body = parse(
      z
        .object({ projectId: z.string(), summary: z.string().min(1).max(500).optional(), body: z.string().max(20_000).optional(), pinned: z.boolean().optional(), status: Status.optional() })
        .refine((v) => v.summary !== undefined || v.body !== undefined || v.pinned !== undefined || v.status !== undefined, { message: 'Nothing to update' }),
      req.body,
    );
    const { projectId, ...patch } = body;
    return { record: store.memory.update(projectId, id, patch) };
  });

  app.delete('/api/v1/memory/:id', async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    store.memory.delete(projectId, id);
    return reply.status(204).send();
  });

  app.post('/api/v1/memory/reindex', async () => {
    const t = Date.now();
    store.rebuildFts();
    store.ftsIntegrityCheck();
    return { ok: true, durationMs: Date.now() - t };
  });

  /** Search plus a preview of what would fit in the startup memory budget. */
  // A decision recorded by the model through MCP. Model-written text is untrusted: secrets are redacted,
  // confidence is below a user-written record, and it is never pinned.
  app.post('/api/v1/memory/decisions', async (req, reply) => {
    const body = parse(z.object({ projectId: z.string(), summary: z.string().trim().min(3).max(300), rationale: z.string().max(4000).default('') }), req.body);
    store.projects.get(body.projectId);
    const record = store.memory.create({
      projectId: body.projectId,
      category: 'decision',
      summary: redactString(body.summary),
      body: redactString(body.rationale),
      confidence: 0.6,
      pinned: false,
    });
    return reply.status(201).send({ record });
  });

  app.post('/api/v1/memory/search', async (req) => {
    const body = parse(z.object({ projectId: z.string(), query: z.string().max(1000), limit: z.number().int().min(1).max(100).default(20) }), req.body);
    store.projects.get(body.projectId);
    const results = store.memory.search(body.projectId, body.query, body.limit).map((r) => ({ ...r, estimatedTokens: estimateTokens(recordText(r)) }));
    const budget = store.settings.resolve(body.projectId).budgets.startupMemoryTokens;
    const pack = packWithinBudget(results, budget, recordText);
    return {
      results,
      preview: { budgetTokens: budget, includedIds: pack.included.map((r) => r.id), estimatedTokens: pack.tokens, method: TOKEN_ESTIMATE_METHOD, note: 'Preview of budget packing only; full ranking (freshness, provenance, dedup) arrives in Phase 5.' },
    };
  });
}
