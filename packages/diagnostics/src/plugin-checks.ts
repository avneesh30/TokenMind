import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { claudeSettingsPath, execArgs, statusLineCommand, TOKENMIND_VERSION, type WorkspaceIdentity } from '@tokenmind/core';
import { buildCheckpoint, continuationPacket, verifyCheckpoint } from '@tokenmind/memory';
import { Db, Store } from '@tokenmind/storage';
import type { Check, CheckOutcome, DoctorContext, Shared } from './checks.ts';

/** Claude Code builds TokenMind has been run against (docs/capabilities.md). */
export const TESTED_CLAUDE_CODE = ['2.1.345'];
/** The plugin's `engines["claude-code"]` floor: its UI module needs function hooks. */
export const MIN_CLAUDE_CODE = '2.1.345';

/** Compare dotted numeric versions: negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
/** Status line budget for TokenMind's own work (§8). Node start-up is reported separately. */
export const STATUSLINE_TARGET_MS = 50;
/** Hooks that fire only on some sessions; never having seen one is not a fault. */
const OCCASIONAL_HOOKS = new Set(['PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop', 'PostToolUseFailure', 'SessionEnd']);

interface PluginEntry {
  id: string;
  version?: string;
  scope?: string;
  enabled?: boolean;
  installPath?: string;
  errors?: unknown[];
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function manifestHooks(pluginDir: string): Promise<string[]> {
  const j = (await readJson(path.join(pluginDir, 'hooks', 'hooks.json'))) as { hooks?: Record<string, unknown> };
  return Object.keys(j.hooks ?? {}).sort();
}

/** `claude plugin list --json`, once per doctor run. */
const listCache = new WeakMap<Shared, Promise<{ ok: true; entry: PluginEntry | null } | { ok: false; message: string }>>();
function pluginList(ctx: DoctorContext, shared: Shared) {
  let p = listCache.get(shared);
  if (!p) {
    p = (async () => {
      const r = await execArgs(ctx.claudeBinary ?? 'claude', ['plugin', 'list', '--json'], { timeoutMs: 15_000 });
      if (!r.ok) return { ok: false as const, message: r.stderr.split('\n')[0] || 'claude plugin list failed' };
      try {
        const list = JSON.parse(r.stdout) as PluginEntry[];
        return { ok: true as const, entry: list.find((e) => e.id === 'tokenmind' || e.id.startsWith('tokenmind@')) ?? null };
      } catch {
        return { ok: false as const, message: 'claude plugin list returned non-JSON output' };
      }
    })();
    listCache.set(shared, p);
  }
  return p;
}

function fixtureWorkspace(root: string): WorkspaceIdentity {
  return { cwd: root, rootPath: root, isGit: false, gitCommonDir: null, isWorktree: false, repoFingerprint: null } as WorkspaceIdentity;
}

/** Run the installed status line with a synthetic snapshot and time it. */
function timeStatusLine(command: string, timeoutMs: number): Promise<{ ms: number; out: string; timedOut: boolean }> {
  const snap = JSON.stringify({ session_id: 'tokenmind-doctor-probe', version: 'doctor', context_window: { context_window_size: 200_000, current_usage: null } });
  return new Promise((resolve) => {
    const t0 = performance.now();
    let out = '';
    const child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env } });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ ms: performance.now() - t0, out, timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ ms: performance.now() - t0, out, timedOut: false });
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ ms: performance.now() - t0, out, timedOut: false });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(snap);
  });
}

async function nodeStartupMs(): Promise<number> {
  const t0 = performance.now();
  await execArgs(process.execPath, ['-e', ''], { timeoutMs: 5000 });
  return performance.now() - t0;
}

const INSTALL = 'See README, section "Claude Code plugin" (try it first with `claude --plugin-dir plugins/claude-code`).';

export const PLUGIN_CHECKS: Check[] = [
  {
    id: 'plugin.installed',
    title: 'Claude Code plugin',
    async run(ctx, shared): Promise<CheckOutcome> {
      const r = await pluginList(ctx, shared);
      if (!r.ok) return { status: 'warn', message: `Cannot read installed plugins: ${r.message}`, fix: `Install Claude Code ${MIN_CLAUDE_CODE} or newer on PATH.` };
      if (!r.entry) return { status: 'warn', message: 'Not installed', fix: INSTALL };
      const errors = r.entry.errors?.length ?? 0;
      if (errors) return { status: 'fail', message: `${r.entry.id} has ${errors} load error(s): ${JSON.stringify(r.entry.errors).slice(0, 200)}`, fix: 'Run `claude plugin validate` on the plugin folder and reinstall.' };
      if (r.entry.enabled === false) return { status: 'warn', message: `${r.entry.id} is installed but disabled`, fix: `claude plugin enable ${r.entry.id}` };
      return { status: 'pass', message: `${r.entry.id} v${r.entry.version ?? '?'} (${r.entry.scope ?? 'scope ?'}), enabled` };
    },
  },
  {
    id: 'plugin.hooks',
    title: 'Plugin hooks registered',
    async run(ctx, shared): Promise<CheckOutcome> {
      if (!ctx.pluginDir) return { status: 'skip', message: 'Plugin source folder not known' };
      const expected = await manifestHooks(ctx.pluginDir);
      const r = await pluginList(ctx, shared);
      if (!r.ok || !r.entry?.installPath) return { status: 'skip', message: `Plugin not installed; this build registers ${expected.length} hooks` };
      let installed: string[];
      try {
        installed = await manifestHooks(r.entry.installPath);
      } catch {
        return { status: 'fail', message: `No readable hooks/hooks.json in ${r.entry.installPath}`, fix: 'Reinstall the plugin.' };
      }
      const missing = expected.filter((h) => !installed.includes(h));
      if (missing.length) return { status: 'warn', message: `Installed copy lacks ${missing.join(', ')} (older plugin version)`, fix: 'Update the plugin: `claude plugin update tokenmind`.' };
      return { status: 'pass', message: `${installed.length}/${expected.length} hooks: ${installed.join(', ')}` };
    },
  },
  {
    id: 'plugin.hooks_reachable',
    title: 'Hooks reachable',
    async run(ctx, shared): Promise<CheckOutcome> {
      const s = await shared.status();
      if (!s?.ok) return { status: 'skip', message: 'Daemon not reachable' };
      if (!ctx.pluginDir) return { status: 'skip', message: 'Plugin source folder not known' };
      const expected = await manifestHooks(ctx.pluginDir);
      const seen = s.body.events?.byHook ?? {};
      const never = expected.filter((h) => !seen[h]);
      if (never.length === expected.length) return { status: 'warn', message: 'No hook event received yet', fix: 'Start a Claude Code session with the plugin installed.' };
      const core = never.filter((h) => !OCCASIONAL_HOOKS.has(h));
      const counts = expected.filter((h) => seen[h]).map((h) => `${h} ${seen[h]}`).join(', ');
      if (core.length) return { status: 'warn', message: `Never received: ${core.join(', ')}. Seen: ${counts}`, fix: 'Check `/hooks` in Claude Code and the hook error log (`tokenmind logs`).' };
      const rare = never.length ? ` · not yet seen (fire only sometimes): ${never.join(', ')}` : '';
      return { status: 'pass', message: `${counts}${rare}` };
    },
  },
  {
    id: 'plugin.hook_errors',
    title: 'Hook client errors',
    async run(ctx): Promise<CheckOutcome> {
      let text: string;
      try {
        text = await readFile(path.join(ctx.paths.logsDir, 'hook-errors.log'), 'utf8');
      } catch {
        return { status: 'pass', message: 'None logged' };
      }
      const day = Date.now() - 86_400_000;
      const recent = text
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l) as { at: string; hook: string; error: string };
          } catch {
            return null;
          }
        })
        .filter((e): e is { at: string; hook: string; error: string } => !!e && Date.parse(e.at) > day);
      if (!recent.length) return { status: 'pass', message: 'None in the last 24 hours' };
      const last = recent[recent.length - 1]!;
      return { status: 'warn', message: `${recent.length} in the last 24 hours; last: ${last.hook} ${last.error} at ${last.at}`, fix: 'Hooks failed open (Claude Code was not affected). Check `tokenmind daemon status`.' };
    },
  },
  {
    id: 'storage.fts_sync',
    title: 'FTS5 index in sync',
    async run(ctx): Promise<CheckOutcome> {
      // Plain connection: the doctor must not run migrations on the user's database.
      let db: Db | null = null;
      try {
        await readFile(ctx.paths.dbPath).catch(() => {
          throw new Error('database not created yet');
        });
        db = new Db(ctx.paths.dbPath);
        const records = Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM memory_records')?.n ?? 0);
        const indexed = Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM memory_fts')?.n ?? 0);
        db.exec("INSERT INTO memory_fts (memory_fts) VALUES ('integrity-check')");
        if (records !== indexed) return { status: 'fail', message: `${records} records, ${indexed} indexed`, fix: 'Rebuild it: dashboard Memory → Reindex, or POST /api/v1/memory/reindex.' };
        return { status: 'pass', message: `${records} records, all indexed, integrity ok` };
      } catch (err) {
        return { status: 'fail', message: `FTS check failed: ${(err as Error).message}`, fix: 'Rebuild the index from the dashboard Memory screen.' };
      } finally {
        db?.close();
      }
    },
  },
  {
    id: 'memory.fixture',
    title: 'Memory retrieval and project isolation',
    async run(): Promise<CheckOutcome> {
      // Temporary in-memory fixture: never touches the real database.
      const store = Store.open(':memory:');
      try {
        const a = store.projects.upsertFromWorkspace(fixtureWorkspace('/tokenmind-doctor/a'), () => true, 'fixture A').project;
        const b = store.projects.upsertFromWorkspace(fixtureWorkspace('/tokenmind-doctor/b'), () => true, 'fixture B').project;
        store.memory.create({ projectId: a.id, category: 'decision', summary: 'Use the zebra-checkpoint format', body: 'doctor fixture' });
        store.memory.create({ projectId: b.id, category: 'convention', summary: 'Tabs for indentation', body: 'doctor fixture' });
        const hitA = store.memory.search(a.id, 'zebra checkpoint');
        const leakB = store.memory.search(b.id, 'zebra checkpoint');
        if (hitA.length !== 1) return { status: 'fail', message: `Retrieval returned ${hitA.length} results for a known record`, fix: 'Report this; memory search is broken.' };
        if (leakB.length !== 0) return { status: 'fail', message: 'A query in project B returned project A memory', fix: 'Report this; project isolation is broken.' };
        return { status: 'pass', message: 'Fixture record found in its project, not in another' };
      } finally {
        store.close();
      }
    },
  },
  {
    id: 'checkpoint.engine',
    title: 'Checkpoint engine',
    async run(): Promise<CheckOutcome> {
      // Temporary in-memory fixture: build, store, verify and claim a checkpoint. Never touches the real database.
      const store = Store.open(':memory:');
      try {
        const project = store.projects.upsertFromWorkspace(fixtureWorkspace('/tokenmind-doctor/ckpt'), () => true, 'fixture').project;
        const conv = store.conversations.create(project.id, 'doctor fixture');
        const session = store.sessions.register({ projectId: project.id, logicalConversationId: conv.id, provider: 'claude-code', providerSessionId: 'doctor-ckpt', mode: 'native', startSource: 'startup', model: null, branch: null, worktreePath: null }).session;
        const event = store.events.insert({
          id: 'doctor-todo', dedupeKey: 'doctor-todo', projectId: project.id, sessionId: session.id, type: 'hook', hookEventName: 'PostToolUse',
          occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(), claudeCodeVersion: null,
          payload: { hook_event_name: 'PostToolUse', tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'Doctor fixture step', status: 'in_progress', activeForm: 'Checking' }] } },
        }).event;
        const c = buildCheckpoint({ projectId: project.id, logicalConversationId: conv.id, physicalSessionId: session.id, taskId: null, rootPath: project.rootPath, events: [event], git: null, decisions: [] });
        const check = verifyCheckpoint(c);
        if (!check.ok || c.objective !== 'Doctor fixture step') return { status: 'fail', message: `Fixture checkpoint is wrong (${check.ok ? `objective "${c.objective}"` : check.reason})`, fix: 'Report this; the checkpoint builder is broken.' };
        const stored = store.checkpoints.save({ projectId: project.id, logicalConversationId: conv.id, physicalSessionId: session.id, taskId: null, payload: c, checksum: c.checksum, createdAt: c.createdAt });
        const successor = (providerSessionId: string) =>
          store.sessions.register({ projectId: project.id, logicalConversationId: conv.id, provider: 'claude-code', providerSessionId, mode: 'native', startSource: 'clear', model: null, branch: null, worktreePath: null }).session.id;
        const first = store.checkpoints.claim(project.id, stored.id, successor('doctor-successor'), new Date().toISOString());
        const second = store.checkpoints.claim(project.id, stored.id, successor('doctor-other'), new Date().toISOString());
        if (!first || second) return { status: 'fail', message: 'A checkpoint could be claimed twice, or not at all', fix: 'Report this; the one-time claim is broken.' };
        const packet = continuationPacket(c, { projectName: 'fixture', budgetTokens: 3000 });
        return { status: 'pass', message: `Fixture checkpoint built, verified and claimed once · continuation ~${packet.tokens} tokens` };
      } catch (err) {
        return { status: 'fail', message: `Checkpoint fixture failed: ${(err as Error).message}`, fix: 'Report this with `tokenmind doctor --json`.' };
      } finally {
        store.close();
      }
    },
  },
  {
    id: 'statusline',
    title: 'Status line',
    async run(ctx): Promise<CheckOutcome> {
      const file = ctx.claudeSettingsPath ?? claudeSettingsPath();
      let settings: { statusLine?: { type?: string; command?: string } } = {};
      try {
        settings = (await readJson(file)) as typeof settings;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { status: 'warn', message: `Cannot read ${file}: ${(err as Error).message}` };
      }
      const ours = statusLineCommand(ctx.paths);
      const cmd = settings.statusLine?.command;
      if (cmd !== ours) {
        return {
          status: 'warn',
          message: cmd ? `Your status line is your own (${cmd.slice(0, 60)}); TokenMind's is not installed` : 'Not installed; context occupancy stays unknown',
          fix: '`tokenmind statusline install` shows the change; add --yes to apply (your current line is kept).',
        };
      }
      const [run, node] = await Promise.all([timeStatusLine(cmd, 2000), nodeStartupMs()]);
      if (run.timedOut) return { status: 'fail', message: 'Script did not answer within 2 s', fix: 'Check `tokenmind daemon status`; reinstall with `tokenmind statusline install --yes`.' };
      if (!run.out.includes('TokenMind')) return { status: 'fail', message: 'Script printed no TokenMind line', fix: 'Reinstall with `tokenmind statusline uninstall --yes` then `install --yes`.' };
      const own = Math.max(0, run.ms - node);
      const msg = `${Math.round(run.ms)} ms total (Node start-up ${Math.round(node)} ms, TokenMind ~${Math.round(own)} ms)`;
      return own <= STATUSLINE_TARGET_MS ? { status: 'pass', message: msg } : { status: 'warn', message: `${msg}, over the ${STATUSLINE_TARGET_MS} ms target`, fix: 'Check the daemon load and any previous status line command it composes with.' };
    },
  },
  {
    id: 'telemetry.context',
    title: 'Context telemetry',
    async run(_ctx, shared): Promise<CheckOutcome> {
      const s = await shared.status();
      if (!s?.ok) return { status: 'skip', message: 'Daemon not reachable' };
      const t = (s.body.telemetry ?? {}) as { state?: string; percent?: number | null; sampledAt?: string | null; reason?: string };
      if (t.state === 'measured') return { status: 'pass', message: `${t.percent}% from the status line (measured), sampled ${t.sampledAt}` };
      if (t.state === 'stale') return { status: 'warn', message: `${t.percent}% but stale: ${t.reason}`, fix: 'The status line refreshes on each turn; check it is still installed.' };
      return { status: 'warn', message: `unknown: ${t.reason ?? 'no source'}`, fix: '`tokenmind statusline install` (OTel arrives in Phase 7).' };
    },
  },
  {
    id: 'versions',
    title: 'Versions',
    async run(ctx, shared): Promise<CheckOutcome> {
      const r = await execArgs(ctx.claudeBinary ?? 'claude', ['--version'], { timeoutMs: 5000 });
      const cc = r.ok ? (/(\d+\.\d+\.\d+)/.exec(r.stdout)?.[1] ?? null) : null;
      const plugin = await pluginList(ctx, shared);
      const pv = plugin.ok && plugin.entry ? (plugin.entry.version ?? '?') : 'not installed';
      const msg = `TokenMind ${TOKENMIND_VERSION} · plugin ${pv} · Claude Code ${cc ?? 'not found'}`;
      if (!cc) return { status: 'warn', message: msg, fix: 'Install Claude Code on PATH to check compatibility.' };
      if (compareVersions(cc, MIN_CLAUDE_CODE) < 0) {
        return {
          status: 'warn',
          message: `${msg}: older than the ${MIN_CLAUDE_CODE} the plugin needs`,
          fix: `Update the claude on PATH. Sessions it runs get no TokenMind UI or commands; the Claude desktop app ships its own newer build.`,
        };
      }
      if (!TESTED_CLAUDE_CODE.includes(cc)) return { status: 'warn', message: `${msg} (tested: ${TESTED_CLAUDE_CODE.join(', ')})`, fix: 'Likely fine; report problems with `tokenmind doctor --json` output.' };
      return { status: 'pass', message: `${msg} (tested)` };
    },
  },
];
