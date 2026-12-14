import { randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import {
  AttachProjectRequestSchema,
  CreateConversationRequestSchema,
  HookEventEnvelopeSchema,
  PatchProjectRequestSchema,
  type WsEvent,
} from '@tokenmind/contracts';
import { describeCapabilities, NativeClaudeCodeAdapter } from '@tokenmind/adapters';
import { packWithinBudget, TOKEN_ESTIMATE_METHOD, TOKENMIND_VERSION, TokenMindError, type RuntimePaths } from '@tokenmind/core';
import type { Store, StoredEvent } from '@tokenmind/storage';
import { z } from 'zod';
import { BrowserAuth, readCookie, SESSION_COOKIE, sessionCookie } from './browser-auth.ts';
import { EventBus } from './bus.ts';
import { IngestService, type IngestOptions } from './ingest.ts';
import { registerInsightRoutes } from './routes/insights.ts';
import { projectForPath, registerUiRoutes } from './routes/ui.ts';
import { evaluateHandoff } from './handoff.ts';
import { contextStatus, handleStatusLine, PluginContextSchema, recordPluginContext, StatusLineSnapshotSchema } from './telemetry.ts';
import { startupMessage } from './startup.ts';
import { registerMemoryRoutes } from './routes/memory.ts';
import { registerShieldRoutes } from './routes/shield.ts';
import { defaultKeyStore, ShieldVault, type KeyStore } from './shield.ts';
import { TicketStore } from './tickets.ts';
import { assertSettingsPatch, parse } from './validate.ts';

export interface ServerOptions {
  store: Store;
  token: string;
  startedAt?: Date;
  /** Origins allowed to call the API from a browser (the local dashboard). Empty = none. */
  allowedOrigins?: string[];
  logger?: FastifyServerOptions['logger'];
  ingest?: IngestOptions;
  pid?: number;
  /** Data directory, needed for diagnostics run from the dashboard. */
  paths?: RuntimePaths;
  /** Where Secret Shield's vault key lives; by default the Keychain on macOS, else a key file (in memory without `paths`). */
  shieldKeys?: KeyStore;
  /** Built dashboard (apps/dashboard/dist). Served at / when present. */
  dashboardDir?: string;
  /** Demo data directory: the dashboard shows a banner on every screen. */
  demo?: boolean;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const PUBLIC_ROUTES = new Set(['GET /api/v1/health', 'POST /api/v1/auth/exchange']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface DaemonApp {
  app: FastifyInstance;
  bus: EventBus;
  ingest: IngestService;
  tickets: TicketStore;
  browserAuth: BrowserAuth;
}

export async function buildServer(opts: ServerOptions): Promise<DaemonApp> {
  const { store } = opts;
  const startedAt = opts.startedAt ?? new Date();
  const allowedOrigins = new Set(opts.allowedOrigins ?? []);
  const tokenBuf = Buffer.from(opts.token);
  const bus = new EventBus();
  const ingest = new IngestService(store, bus, opts.ingest);
  const tickets = new TicketStore();
  const browserAuth = new BrowserAuth();
  const native = new NativeClaudeCodeAdapter();

  const app = Fastify({
    logger: opts.logger ?? false,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    bodyLimit: 1024 * 1024,
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-correlation-id', req.id);
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');

    // DNS-rebinding defence: only loopback Host names are served.
    const host = (req.headers.host ?? '').toLowerCase();
    const hostname = host.replace(/:\d+$/, '');
    if (!LOOPBACK_HOSTS.has(hostname)) throw new TokenMindError('forbidden_host', 'Host not allowed', 403);

    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/')) {
      // Dashboard static files: public (they contain no data). Strict CSP, no inline script or style.
      reply.header(
        'content-security-policy',
        `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws://${host}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      );
      return;
    }
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");

    // Browser requests must be same-origin or from an allowed origin (CSRF / cross-site WebSocket defence).
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${host}` && !allowedOrigins.has(origin)) throw new TokenMindError('forbidden_origin', 'Origin not allowed', 403);

    const route = `${req.method} ${path}`;
    if (PUBLIC_ROUTES.has(route) || route === 'GET /api/v1/ws') return;
    if (checkBearer(req.headers.authorization, tokenBuf)) return;
    if (browserAuth.valid(readCookie(req.headers.cookie, SESSION_COOKIE))) {
      // Cookie-authenticated writes must carry an Origin (always sent by browsers on fetch POST/PATCH/DELETE).
      if (!SAFE_METHODS.has(req.method) && origin === undefined) throw new TokenMindError('origin_required', 'Origin header required', 403);
      return;
    }
    throw new TokenMindError('unauthorized', 'Missing or invalid token', 401);
  });

  app.setErrorHandler((err, req, reply) => {
    const correlationId = String(req.id);
    if (err instanceof TokenMindError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, correlationId, details: err.details } });
    }
    const fe = err as { statusCode?: number; code?: string; message?: string };
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return reply.status(fe.statusCode).send({ error: { code: fe.code ?? 'bad_request', message: fe.message ?? 'Bad request', correlationId } });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'internal_error', message: 'Internal error', correlationId } });
  });

  const serveDashboard = opts.dashboardDir !== undefined && existsSync(`${opts.dashboardDir}/index.html`);
  if (serveDashboard) {
    await app.register(fastifyStatic, { root: opts.dashboardDir!, prefix: '/', index: false, wildcard: true, cacheControl: false });
    app.get('/', (_req, reply) => reply.sendFile('index.html'));
  }

  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    // Client-side routes of the dashboard fall back to index.html.
    if (serveDashboard && req.method === 'GET' && !path.startsWith('/api/') && !path.includes('.')) return reply.sendFile('index.html');
    return reply.status(404).send({ error: { code: 'not_found', message: 'Route not found', correlationId: String(req.id) } });
  });

  // ---- browser auth
  app.post('/api/v1/auth/bootstrap', async (req) => {
    if (!checkBearer(req.headers.authorization, tokenBuf)) throw new TokenMindError('unauthorized', 'Bootstrap codes need the local token', 401);
    return browserAuth.issueCode();
  });

  app.post('/api/v1/auth/exchange', async (req, reply) => {
    const { code } = parse(z.object({ code: z.string().min(10).max(200) }), req.body);
    const session = browserAuth.exchange(code);
    if (!session) throw new TokenMindError('invalid_code', 'This sign-in link has expired or was already used. Run `tokenmind dashboard` again.', 401);
    reply.header('set-cookie', sessionCookie(session.sessionId, session.maxAgeSec));
    return { ok: true };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    browserAuth.revoke(readCookie(req.headers.cookie, SESSION_COOKIE));
    reply.header('set-cookie', sessionCookie('', 0));
    return { ok: true };
  });

  app.get('/api/v1/auth/session', async (req) => ({ authenticated: true, via: checkBearer(req.headers.authorization, tokenBuf) ? 'token' : 'cookie' }));

  // ---- health, capabilities, status
  app.get('/api/v1/health', async () => ({
    ok: true,
    service: 'tokenmind-daemon' as const,
    version: TOKENMIND_VERSION,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
  }));

  app.get('/api/v1/capabilities', async () => ({
    mode: 'native',
    adapters: [describeCapabilities(native)],
    features: {
      hookIngest: 'available',
      eventStream: 'available',
      projects: 'available',
      settings: 'available',
      memoryStorage: 'available',
      memoryRetrieval: 'available',
      checkpoints: 'available',
      clearHandoff: 'available (native: TokenMind asks, the person runs /clear)',
      statusLine: 'available',
      otelIngest: 'planned (Phase 7)',
      managedMode: 'planned (Phase 6, API key only; ADR 0003)',
    },
  }));

  app.get('/api/v1/status', async () => {
    const projects = store.projects.list();
    const active = projects
      .flatMap((p) =>
        store.sessions
          .listByProject(p.id, 20)
          .filter((s) => s.state !== 'ENDED' && s.state !== 'ARCHIVED_PREDECESSOR')
          .map((s) => ({ ...s, projectName: p.displayName, context: contextStatus(store.usage.latestForSession(p.id, s.id), s) })),
      )
      .sort((a, b) => (b.lastEventAt ?? '').localeCompare(a.lastEventAt ?? ''));
    const current = active[0]?.context ?? contextStatus(null, null);
    return {
      demo: opts.demo === true,
      dataDir: opts.paths?.dataDir ?? null,
      daemon: { version: TOKENMIND_VERSION, startedAt: startedAt.toISOString(), uptimeMs: Date.now() - startedAt.getTime(), pid: opts.pid ?? process.pid },
      schemaVersion: store.schemaVersion(),
      projects: { total: projects.length, attached: projects.filter((p) => p.status === 'attached').length },
      activeSessions: active,
      events: { lastSeq: store.events.latestSeq(), lastEventAt: store.events.latestAt(), byHook: store.events.countByHook() },
      // Context of the most recently active session; per-session values are on activeSessions[].context.
      telemetry: { contextOccupancy: current.percent === null ? 'unknown' : `${Math.round(current.percent)}%`, state: current.state, percent: current.percent, sampledAt: current.sampledAt, reason: current.reason },
    };
  });

  // ---- status line telemetry: record the snapshot and return the rendered TokenMind segment
  app.post('/api/v1/telemetry/statusline', async (req) => {
    const snap = parse(StatusLineSnapshotSchema, req.body);
    return handleStatusLine(store, snap);
  });

  // Context from the TokenMind panel (Claude Code's own breakdown). While the session is idle after a turn, it is
  // also a safe boundary, so the handoff policy runs here too.
  app.post('/api/v1/telemetry/context', async (req) => {
    const body = parse(PluginContextSchema, req.body);
    const r = recordPluginContext(store, body);
    if (!r) return { recorded: false, known: false, handoff: null };
    const last = store.events.listLatest({ projectId: r.projectId, sessionId: r.sessionId, limit: 1 })[0];
    const idle = last?.hookEventName === 'Stop';
    const handoff = idle ? await evaluateHandoff(store, r.projectId, r.sessionId).catch(() => null) : null;
    return { recorded: r.recorded, known: true, handoff };
  });

  app.get('/api/v1/sessions/:id/context', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    const s = store.sessions.get(projectId, id);
    const latest = store.usage.latestForSession(projectId, id);
    return { context: contextStatus(latest, s), rateLimits: latest?.rateLimits ?? null, model: latest?.model ?? s.model, history: store.usage.history(projectId, id) };
  });

  // Compact project summary for the MCP server: counts, pinned memory within the startup budget, context.
  app.get('/api/v1/projects/:id/context', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const project = store.projects.get(id);
    const settings = store.settings.resolve(id);
    const sessions = store.sessions.listByProject(id, 50);
    const active = sessions.find((s) => s.state !== 'ENDED' && s.state !== 'ARCHIVED_PREDECESSOR') ?? null;
    const pinned = store.memory.list(id, { status: 'active', limit: 200 }).filter((r) => r.pinned);
    const pack = packWithinBudget(pinned, settings.budgets.startupMemoryTokens, (r) => `${r.summary}\n${r.body}`);
    return {
      project: { id: project.id, displayName: project.displayName, rootPath: project.rootPath, isGit: project.isGit },
      sessions: { total: sessions.length, active: active ? { id: active.id, sequence: active.sequence, model: active.model, startedAt: active.startedAt } : null },
      memory: { total: store.memory.count(id), pinned: pack.included.map((r) => ({ id: r.id, category: r.category, summary: r.summary })), pinnedTokens: pack.tokens, budgetTokens: settings.budgets.startupMemoryTokens, method: TOKEN_ESTIMATE_METHOD },
      context: active ? contextStatus(store.usage.latestForSession(id, active.id), active) : contextStatus(null, null),
    };
  });

  // Project that contains a path (realpath, then longest attached root prefix). Used by the MCP server.
  app.get('/api/v1/projects/resolve', async (req) => {
    const { path: p } = parse(z.object({ path: z.string().min(1).max(4096) }), req.query);
    const match = projectForPath(store, p);
    if (!match) throw new TokenMindError('not_found', 'No attached project contains this path', 404);
    return { project: match };
  });

  // ---- events
  app.post('/api/v1/events', async (req, reply) => {
    const env = parse(HookEventEnvelopeSchema, req.body);
    const result = await ingest.ingestHook(env);
    // SessionStart gets a user-only confirmation and the bounded startup packet; Stop runs the handoff policy (a safe boundary).
    let hookOutput = env.hookEventName === 'SessionStart' ? await startupMessage(store, result, env.payload) : undefined;
    if (env.hookEventName === 'Stop' && result.accepted && !result.duplicate && result.projectId && result.sessionId) {
      const handoff = await evaluateHandoff(store, result.projectId, result.sessionId).catch((err: unknown) => {
        app.log.warn({ err }, 'handoff check failed');
        return null;
      });
      if (handoff?.message) hookOutput = { systemMessage: handoff.message };
    }
    return reply.status(result.accepted && !result.duplicate ? 201 : 200).send(hookOutput ? { ...result, hookOutput } : result);
  });

  app.get('/api/v1/events', async (req) => {
    const q = parse(
      z.object({
        cursor: z.coerce.number().int().min(0).default(0),
        projectId: z.string().optional(),
        sessionId: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(1000).default(100),
        order: z.enum(['asc', 'desc']).default('asc'),
      }),
      req.query,
    );
    if (q.projectId) store.projects.get(q.projectId);
    if (q.order === 'desc') {
      // Newest first; `cursor` (when > 0) pages back to events older than it.
      const events = store.events.listLatest({ projectId: q.projectId, sessionId: q.sessionId, limit: q.limit, before: q.cursor > 0 ? q.cursor : undefined });
      return { events, nextCursor: events.at(-1)?.seq ?? q.cursor };
    }
    const events = store.events.listAfter(q.cursor, { projectId: q.projectId, sessionId: q.sessionId, limit: q.limit });
    return { events, nextCursor: events.at(-1)?.seq ?? q.cursor };
  });

  // ---- projects
  app.get('/api/v1/projects', async (req) => {
    const q = parse(z.object({ status: z.enum(['attached', 'detached']).optional() }), req.query);
    return { projects: store.projects.list(q.status).map((p) => ({ ...p, memoryCount: store.memory.count(p.id) })) };
  });

  app.post('/api/v1/projects', async (req, reply) => {
    const body = parse(AttachProjectRequestSchema, req.body);
    const res = await ingest.attach(body.path, body.displayName);
    return reply.status(res.created ? 201 : 200).send(res);
  });

  app.get('/api/v1/projects/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const project = store.projects.get(id);
    return { project, memoryCount: store.memory.count(id), conversations: store.conversations.list(id), settings: store.settings.resolve(id) };
  });

  app.patch('/api/v1/projects/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    return { project: store.projects.patch(id, parse(PatchProjectRequestSchema, req.body)) };
  });

  app.delete('/api/v1/projects/:id', async (req, reply) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { confirm } = parse(z.object({ confirm: z.string().optional() }), req.query);
    store.projects.get(id);
    if (confirm !== id) {
      throw new TokenMindError('confirmation_required', 'Deleting a project removes all its TokenMind data. Repeat with ?confirm=<projectId>. To keep data, detach instead (PATCH status=detached).', 409);
    }
    store.projects.delete(id);
    return reply.status(204).send();
  });

  // ---- conversations and sessions
  app.get('/api/v1/conversations', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    store.projects.get(projectId);
    return { conversations: store.conversations.list(projectId) };
  });

  app.post('/api/v1/conversations', async (req, reply) => {
    const body = parse(CreateConversationRequestSchema, req.body);
    store.projects.get(body.projectId);
    return reply.status(201).send({ conversation: store.conversations.create(body.projectId, body.title) });
  });

  app.get('/api/v1/sessions', async (req) => {
    const q = parse(z.object({ projectId: z.string(), conversationId: z.string().optional() }), req.query);
    store.projects.get(q.projectId);
    return { sessions: q.conversationId ? store.sessions.listByConversation(q.projectId, q.conversationId) : store.sessions.listByProject(q.projectId) };
  });

  app.get('/api/v1/sessions/:id', async (req) => {
    const { id } = parse(z.object({ id: z.string() }), req.params);
    const { projectId } = parse(z.object({ projectId: z.string() }), req.query);
    const injected = store.injections.sessionTotals(projectId, id);
    return {
      session: store.sessions.get(projectId, id),
      transitions: store.sessions.transitions(projectId, id),
      injections: {
        tokensEstimate: injected.tokens,
        records: injected.recordIds.size,
        kinds: [...injected.kinds],
        compactionRestores: store.injections.forSession(projectId, id).filter((i) => i.kind === 'compaction').length,
      },
    };
  });

  // ---- settings
  app.get('/api/v1/settings', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string().optional() }), req.query);
    if (projectId) store.projects.get(projectId);
    return {
      effective: store.settings.resolve(projectId),
      globalPatch: store.settings.globalPatch(),
      projectPatch: projectId ? store.settings.projectPatch(projectId) : null,
    };
  });

  app.patch('/api/v1/settings', async (req) => {
    const body = parse(z.object({ projectId: z.string().optional(), patch: z.unknown() }), req.body);
    const patch = assertSettingsPatch(body.patch);
    if (body.projectId) {
      store.projects.get(body.projectId);
      return { effective: store.settings.updateProject(body.projectId, patch) };
    }
    return { effective: store.settings.updateGlobal(patch) };
  });

  app.delete('/api/v1/settings', async (req) => {
    const { projectId } = parse(z.object({ projectId: z.string().optional() }), req.query);
    if (projectId) {
      store.projects.get(projectId);
      store.settings.resetProject(projectId);
    } else {
      store.settings.resetGlobal();
    }
    return { effective: store.settings.resolve(projectId) };
  });

  registerMemoryRoutes(app, store);
  registerShieldRoutes(app, store, new ShieldVault(store, opts.shieldKeys ?? defaultKeyStore(opts.paths)));
  registerInsightRoutes(app, store, opts.paths);
  registerUiRoutes(app, store);

  // ---- WebSocket live events
  app.post('/api/v1/ws-ticket', async () => tickets.issue());

  app.get('/api/v1/ws', { websocket: true }, (socket, req) => {
    const ticket = (req.query as Record<string, string | undefined>).ticket;
    if (!tickets.consume(ticket)) {
      socket.close(4401, 'invalid ticket');
      return;
    }
    let projectFilter: string | null = null;
    let unsubscribe: (() => void) | null = null;
    const send = (e: StoredEvent) => {
      if (projectFilter && e.projectId !== projectFilter) return;
      socket.send(JSON.stringify(toWsEvent(e)));
    };
    socket.on('message', (raw) => {
      let msg: { type?: string; cursor?: number; projectId?: string };
      try {
        msg = JSON.parse(String(raw)) as typeof msg;
      } catch {
        socket.send(JSON.stringify({ type: 'error', code: 'bad_message' }));
        return;
      }
      if (msg.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong' }));
        return;
      }
      if (msg.type !== 'subscribe') return;
      unsubscribe?.();
      projectFilter = typeof msg.projectId === 'string' ? msg.projectId : null;
      // Subscribe first, then replay, then drop live events already replayed: no gaps, no duplicates.
      const buffered: StoredEvent[] = [];
      let replaying = true;
      unsubscribe = bus.subscribe((e) => (replaying ? buffered.push(e) : send(e)));
      let cursor = Math.max(0, Number(msg.cursor ?? store.events.latestSeq()));
      for (const e of store.events.listAfter(cursor, { projectId: projectFilter ?? undefined, limit: 1000 })) {
        send(e);
        cursor = e.seq;
      }
      replaying = false;
      for (const e of buffered) if (e.seq > cursor) send(e);
      socket.send(JSON.stringify({ type: 'ready', cursor: Math.max(cursor, store.events.latestSeq()) }));
    });
    socket.on('close', () => unsubscribe?.());
  });

  return { app, bus, ingest, tickets, browserAuth };
}

function checkBearer(header: string | undefined, token: Buffer): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  return given.length === token.length && timingSafeEqual(given, token);
}

export function toWsEvent(e: StoredEvent): WsEvent {
  return {
    eventId: e.id,
    cursor: e.seq,
    type: e.type === 'hook' ? `hook.${e.hookEventName ?? 'unknown'}` : e.type,
    projectId: e.projectId,
    sessionId: e.sessionId,
    timestamp: e.receivedAt,
    payload: e.payload,
  };
}
