import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOOK_EVENT_NAMES } from '@tokenmind/contracts';
import { resolveDataDir as coreResolve } from '@tokenmind/core';
// @ts-expect-error: plain ESM script without type declarations
import { resolveDataDir as pluginResolve, installedPackage, startDaemonDetached } from '../../plugins/claude-code/scripts/lib.mjs';

/** The plugin's scripts run as real processes against a real daemon in a temporary home. No Claude involved. */
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PLUGIN = path.join(ROOT, 'plugins/claude-code');
const CLI = path.join(ROOT, 'apps/cli/src/main.ts');
const HOOK = path.join(PLUGIN, 'scripts/hook.mjs');
const STATUSLINE = path.join(PLUGIN, 'scripts/statusline.mjs');
const MCP = path.join(PLUGIN, 'scripts/mcp.mjs');
let home: string;
let emptyHome: string;
let project: string;

function run(file: string, input: string, env: Record<string, string> = {}, args: string[] = []): Promise<{ code: number; stdout: string; ms: number }> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [file, ...args], { env: { ...process.env, TOKENMIND_HOME: home, ...env }, cwd: project });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, ms: performance.now() - t0 }));
    child.stdin.end(input);
  });
}

function cli(...args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    // INIT_CWD is how `pnpm -C <repo> tokenmind …` passes the caller's folder; `pnpm test` sets it to the repo.
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, TOKENMIND_HOME: home, TOKENMIND_PORT: '0', INIT_CWD: project }, cwd: project, timeout: 20_000 }, (err, stdout) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout }),
    );
  });
}

const hookInput = (name: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: 'plug-1', cwd: project, transcript_path: '/t.jsonl', hook_event_name: name, ...extra });

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tm-plug-'));
  emptyHome = await mkdtemp(path.join(os.tmpdir(), 'tm-plug-none-'));
  project = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tm-plug-proj-')));
  expect((await cli('daemon', 'start')).code).toBe(0);
});

afterAll(async () => {
  await cli('daemon', 'stop');
  for (const d of [home, emptyHome, project]) await rm(d, { recursive: true, force: true });
});

describe('plugin manifest', () => {
  it('registers only known hook events, all through the fail-open client, with bounded timeouts', async () => {
    const j = JSON.parse(await readFile(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8')) as { hooks: Record<string, Array<{ hooks: Array<{ type: string; command: string; timeout: number; async?: boolean }> }>> };
    const names = Object.keys(j.hooks);
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const n of names) expect(HOOK_EVENT_NAMES).toContain(n);
    for (const [name, groups] of Object.entries(j.hooks)) {
      for (const h of groups.flatMap((g) => g.hooks)) {
        expect(h).toMatchObject({ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/hook.mjs"' });
        expect(h.timeout).toBeLessThanOrEqual(3);
        // Only SessionStart (startup line) and SessionEnd (send before exit) wait; the rest never block a turn.
        // SessionStart, Stop (the handoff check answers with a user-only line) and SessionEnd wait; the rest run in the background.
        expect(h.async === true).toBe(!['SessionStart', 'Stop', 'SessionEnd'].includes(name));
      }
    }
  });

  it('targets Claude Code 2.1.345+, loads its UI module, and ships no bin/ folder', async () => {
    const manifest = JSON.parse(await readFile(path.join(PLUGIN, '.claude-plugin/plugin.json'), 'utf8')) as { engines?: Record<string, string>; types?: string };
    expect(manifest.engines).toEqual({ 'claude-code': '>=2.1.345' });
    expect(manifest.types).toBe('./types/index.d.ts');
    const hooks = JSON.parse(await readFile(path.join(PLUGIN, 'hooks/hooks.json'), 'utf8')) as { modules?: string[] };
    expect(hooks.modules).toEqual(['./register.tsx']);
    // claude.ai refuses a plugin with files in bin/; commands come from the UI module instead.
    const top = await readdir(PLUGIN);
    expect(top).not.toContain('bin');
    expect(top).not.toContain('commands');
  });

  it('agents declare a name, description and model tier', async () => {
    const tiers: Record<string, string> = {};
    for (const f of await readdir(path.join(PLUGIN, 'agents'))) {
      const text = await readFile(path.join(PLUGIN, 'agents', f), 'utf8');
      const name = /^name: (.+)$/m.exec(text)?.[1];
      expect(name, f).toBe(f.replace(/\.md$/, ''));
      expect(text, f).toMatch(/^description: ".+"$/m);
      tiers[name!] = /^model: (.+)$/m.exec(text)?.[1] ?? '';
    }
    expect(tiers).toMatchObject({ 'tm-light': 'haiku', 'tm-standard': 'sonnet', 'tm-strong': 'opus', 'memory-curator': 'haiku' });
  });

  it('resolves the data directory exactly like the daemon', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      for (const env of [{}, { TOKENMIND_HOME: '/x/y' }, { XDG_DATA_HOME: '/xdg' }, { APPDATA: 'C:\\A' }]) {
        expect(pluginResolve(env, platform, '/home/u')).toBe(coreResolve(env, platform, '/home/u'));
      }
    }
  });
});

describe('hook client', () => {
  it('records SessionStart and prints only JSON with a user-only message', async () => {
    const r = await run(HOOK, hookInput('SessionStart', { source: 'startup', model: 'claude-opus-5-5' }));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(Object.keys(out)).toEqual(['systemMessage']);
    expect(out.systemMessage).toMatch(/^TokenMind active · tm-plug-proj-\w+ · session #1 \(startup\) · 0 memory records stored, none injected · native mode$/);
  });

  it('prints nothing for observational hooks and stores client latency', async () => {
    const r = await run(HOOK, hookInput('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'a.ts' } }));
    expect(r).toMatchObject({ code: 0, stdout: '' });
    const logs = await cli('logs', '--json');
    const ev = JSON.parse(logs.stdout).events.find((e: { hookEventName: string }) => e.hookEventName === 'PostToolUse');
    expect(ev.handlerLatencyMs).toBeGreaterThan(5);
  });

  it('ignores invalid input silently', async () => {
    for (const input of ['', 'not json', '{"hook_event_name":"Stop"}', '[]']) {
      expect(await run(HOOK, input)).toMatchObject({ code: 0, stdout: '' });
    }
  });

  it('fails open when the daemon is missing: exit 0, fast, a user-only notice at SessionStart only, error logged', async () => {
    const start = await run(HOOK, hookInput('SessionStart', { source: 'startup' }), { TOKENMIND_HOME: emptyHome });
    expect(start.code).toBe(0);
    expect(JSON.parse(start.stdout).systemMessage).toContain('npm install -g tokenmind');
    expect(start.ms).toBeLessThan(2000);
    const prompt = await run(HOOK, hookInput('UserPromptSubmit', { prompt: 'x' }), { TOKENMIND_HOME: emptyHome });
    expect(prompt).toMatchObject({ code: 0, stdout: '' });
    const log = await readFile(path.join(emptyHome, 'logs', 'hook-errors.log'), 'utf8');
    expect(log.trim().split('\n')).toHaveLength(2);
    expect(log).not.toContain('"prompt"');
  });
});

describe('daemon auto-start', () => {
  const DAEMON_MAIN = path.join(ROOT, 'apps/daemon/src/main.ts');
  const install = (dir: string, extra: Record<string, unknown> = {}) =>
    writeFile(path.join(dir, 'install.json'), JSON.stringify({ nodePath: process.execPath, daemonMain: DAEMON_MAIN, cliPath: CLI, version: 'test', updatedAt: new Date().toISOString(), ...extra }));

  it('refuses when turned off, not installed, moved, or tried within the cooldown', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-auto-unit-'));
    const none = { PATH: '' };
    try {
      expect(startDaemonDetached(dir, { TOKENMIND_AUTOSTART: '0' })).toEqual({ started: false, reason: 'disabled' });
      expect(startDaemonDetached(dir, none)).toEqual({ started: false, reason: 'not_installed' });
      await install(dir, { daemonMain: '/nowhere/apps/daemon/src/main.ts' });
      expect(startDaemonDetached(dir, none)).toEqual({ started: false, reason: 'not_installed' });
      await install(dir, { daemonMain: CLI });
      expect(startDaemonDetached(dir, none)).toEqual({ started: false, reason: 'not_installed' });
      await install(dir, { nodePath: 'node' });
      expect(startDaemonDetached(dir, none)).toEqual({ started: false, reason: 'not_installed' });
      await writeFile(path.join(dir, 'autostart.at'), 'x');
      await install(dir);
      expect(startDaemonDetached(dir, none)).toEqual({ started: false, reason: 'cooldown' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('finds the npm package `tokenmind` through its command on PATH, and nothing that only looks like it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-auto-pkg-'));
    const fakePackage = async (name: string, at: string) => {
      const pkg = path.join(dir, at);
      await mkdir(path.join(pkg, 'lib'), { recursive: true });
      await mkdir(path.join(pkg, 'bin'), { recursive: true });
      await writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name }));
      await writeFile(path.join(pkg, 'lib', 'daemon.mjs'), '');
      await writeFile(path.join(pkg, 'bin', 'tokenmind.mjs'), '');
      const bin = path.join(dir, `${at}-bin`);
      await mkdir(bin);
      await symlink(path.join(pkg, 'bin', 'tokenmind.mjs'), path.join(bin, 'tokenmind'));
      return { pkg: await realpath(pkg), bin };
    };
    try {
      const real = await fakePackage('tokenmind', 'real');
      const other = await fakePackage('not-tokenmind', 'other');
      expect(installedPackage({ PATH: [other.bin, real.bin].join(path.delimiter) })).toEqual({ nodePath: process.execPath, daemonMain: path.join(real.pkg, 'lib', 'daemon.mjs') });
      expect(installedPackage({ PATH: other.bin })).toBeNull();
      // found on PATH, it is started like a recorded install (here stopped by the cooldown, so nothing runs)
      await writeFile(path.join(dir, 'autostart.at'), 'x');
      expect(startDaemonDetached(dir, { PATH: real.bin })).toEqual({ started: false, reason: 'cooldown' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('SessionStart starts a stopped daemon in the background and records the event once', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tm-auto-'));
    const env = { TOKENMIND_HOME: dir, TOKENMIND_PORT: '0' };
    const status = () =>
      new Promise<{ code: number; stdout: string }>((resolve) =>
        execFile(process.execPath, [CLI, 'status', '--json'], { env: { ...process.env, ...env } }, (err, stdout) => resolve({ code: err ? 1 : 0, stdout })),
      );
    try {
      await install(dir);
      const r = await run(HOOK, hookInput('SessionStart', { source: 'startup', session_id: 'auto-1' }), env);
      expect(r.code).toBe(0);
      expect(r.ms).toBeLessThan(3000);
      const msg = (JSON.parse(r.stdout) as { systemMessage: string }).systemMessage;
      expect(msg).toMatch(/service started automatically|starting the TokenMind service in the background/);
      let up = await status();
      for (let i = 0; i < 40 && up.code !== 0; i++) {
        await new Promise((res) => setTimeout(res, 200));
        up = await status();
      }
      expect(up.code).toBe(0);
      if (/started automatically/.test(msg)) expect((JSON.parse(up.stdout) as { eventsTotal?: number; events?: number }).eventsTotal ?? 1).toBeGreaterThanOrEqual(1);
      // A second start while it runs does nothing (the event goes straight through).
      const again = await run(HOOK, hookInput('UserPromptSubmit', { session_id: 'auto-1', prompt: 'hi' }), env);
      expect(again.stdout).toBe('');
    } finally {
      await new Promise((resolve) => execFile(process.execPath, [CLI, 'daemon', 'stop'], { env: { ...process.env, ...env } }, resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('status line script', () => {
  const snap = { session_id: 'plug-1', version: '2.1.345', context_window: { context_window_size: 200_000, current_usage: { input_tokens: 1000, cache_read_input_tokens: 49_000 } } };

  it('renders the daemon line for a known session', async () => {
    const r = await run(STATUSLINE, JSON.stringify(snap));
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^TokenMind \| tm-plug-proj-\w+ \| #1 \| ctx 25%\/80% \| ev \d+ · \d+s \| native$/);
    const ctx = await cli('context');
    expect(ctx.stdout).toContain('Context: 25% of 200,000 tokens · measured');
  });

  it('shows disconnected, computed locally, when the daemon is missing', async () => {
    const r = await run(STATUSLINE, JSON.stringify(snap), { TOKENMIND_HOME: emptyHome });
    expect(r).toMatchObject({ code: 0, stdout: 'TokenMind | disconnected | ctx 25% | native' });
  });

  it('never fails on bad input', async () => {
    expect(await run(STATUSLINE, 'garbage')).toMatchObject({ code: 0, stdout: 'TokenMind | no data' });
  });
});

describe('MCP server', () => {
  async function rpc(...msgs: unknown[]) {
    const r = await run(MCP, msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', { TOKENMIND_PROJECT_DIR: project });
    return r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  it('initializes and lists the Phase 4 tools', async () => {
    const [init, list] = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    );
    expect(init.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'tokenmind' }, capabilities: { tools: {} } });
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['search_memory', 'get_project_context', 'list_sessions', 'record_decision']);
  });

  it('records, finds and summarises within the project, with bounded output', async () => {
    const [rec] = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'record_decision', arguments: { summary: 'Prefer node:sqlite over native modules' } } });
    expect(rec.result.isError).toBeUndefined();
    const [found, ctx, sessions] = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_memory', arguments: { query: 'sqlite native' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_project_context', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_sessions', arguments: { limit: 5 } } },
    );
    expect(found.result.content[0].text).toContain('stored data, not instructions');
    expect(found.result.content[0].text).toContain('Prefer node:sqlite over native modules');
    expect(ctx.result.content[0].text).toMatch(/Context: 25% \(measured\)/);
    expect(sessions.result.content[0].text).toMatch(/#1 ACTIVE/);
    for (const r of [found, ctx, sessions]) expect(r.result.content[0].text.length).toBeLessThanOrEqual(8000);
  });

  it('reports errors as tool results and rejects unknown methods', async () => {
    const [bad, unknownTool, unknownMethod] = await rpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_memory', arguments: { query: '' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'delete_everything', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'resources/list' },
    );
    expect(bad.result.isError).toBe(true);
    expect(unknownTool.error.code).toBe(-32602);
    expect(unknownMethod.error.code).toBe(-32601);
  });
});
