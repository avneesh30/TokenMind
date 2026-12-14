import type { FastifyInstance } from 'fastify';
import { TokenMindError } from '@tokenmind/core';
import { SHIELD_CATEGORIES, type Store } from '@tokenmind/storage';
import { z } from 'zod';
import type { ShieldVault } from '../shield.ts';
import { parse } from '../validate.ts';
import { projectForPath } from './ui.ts';

const Kind = z.string().regex(/^[a-z0-9_]{1,40}$/);
const Where = z.object({ projectId: z.string().min(1).max(200).optional(), cwd: z.string().min(1).max(4096).optional() }).refine((w) => w.projectId || w.cwd, { message: 'projectId or cwd is required' });

function projectOf(store: Store, w: { projectId?: string; cwd?: string }): string {
  if (w.projectId) return store.projects.get(w.projectId).id;
  const p = projectForPath(store, w.cwd!);
  if (!p) throw new TokenMindError('not_found', 'No attached project contains this folder', 404);
  return p.id;
}

/**
 * Secret Shield (ADR 0011). The plugin registers the values it hid; the CLI's `secret get` reads one back
 * when a command runs. Listing never returns a value.
 */
export function registerShieldRoutes(app: FastifyInstance, store: Store, vault: ShieldVault): void {
  app.post('/api/v1/shield/register', async (req) => {
    const body = parse(
      z.object({
        cwd: z.string().min(1).max(4096),
        claudeSessionId: z.string().min(1).max(200).optional(),
        values: z.array(z.object({ value: z.string().min(1).max(16_384), kind: Kind, category: z.enum(SHIELD_CATEGORIES) })).min(1).max(200),
      }),
      req.body,
    );
    const projectId = projectOf(store, { cwd: body.cwd });
    const refs = await vault.register(projectId, body.values, body.claudeSessionId ?? null);
    return { projectId, refs: refs.map((r) => ({ n: r.n, kind: r.kind, isNew: r.isNew })) };
  });

  app.get('/api/v1/shield/values', async (req) => {
    const projectId = projectOf(store, parse(Where, req.query));
    return { projectId, values: store.shield.list(projectId), keyStore: vault.keys.name };
  });

  // The values themselves, for the plugin's session table: what was hidden once stays hidden in this project.
  app.get('/api/v1/shield/known', async (req) => {
    const projectId = projectOf(store, parse(Where, req.query));
    return { projectId, values: await vault.known(projectId) };
  });

  app.post('/api/v1/shield/reveal', async (req) => {
    const body = parse(z.object({ projectId: z.string().min(1).max(200).optional(), cwd: z.string().min(1).max(4096).optional(), n: z.number().int().min(1) }), req.body);
    const projectId = projectOf(store, body);
    const found = await vault.reveal(projectId, body.n);
    if (!found) throw new TokenMindError('not_found', `No hidden value #${body.n} in this project`, 404);
    return { projectId, n: body.n, kind: found.kind, value: found.value };
  });

  app.post('/api/v1/shield/mask', async (req) => {
    const body = parse(z.object({ cwd: z.string().min(1).max(4096), texts: z.array(z.string().max(512 * 1024)).min(1).max(20) }), req.body);
    return vault.mask(projectOf(store, { cwd: body.cwd }), body.texts);
  });

  app.delete('/api/v1/shield/values', async (req) => {
    const q = parse(z.object({ projectId: z.string().min(1).max(200).optional(), cwd: z.string().min(1).max(4096).optional(), n: z.coerce.number().int().min(1).optional() }), req.query);
    const projectId = projectOf(store, q);
    return { projectId, forgotten: store.shield.forget(projectId, q.n) };
  });
}
