import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Real processes, real SQLite file, real HTTP on loopback. No Claude involvement:
 * hook events are posted directly, the way the Phase 4 hook client will post them.
 */
const CLI = fileURLToPath(new URL('../../apps/cli/src/main.ts', import.meta.url));
let home: string;
let project: string;
let dashboardDir: string;

function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { env: { ...process.env, TOKENMIND_HOME: home, TOKENMIND_SHIELD_KEYSTORE: 'file', TOKENMIND_PORT: '0', TOKENMIND_DASHBOARD_DIR: dashboardDir, TOKENMIND_CLAUDE_BIN: path.join(home, 'no-claude'), TOKENMIND_CLAUDE_SETTINGS: path.join(home, 'no-settings.json') }, timeout: 20_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

async function daemonInfo() {
  return JSON.parse(await readFile(path.join(home, 'daemon.json'), 'utf8')) as { port: number; pid: number };
}

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tm-home-'));
  project = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tm-proj-')));
  // A stand-in dashboard build, so these tests don't depend on `pnpm build` having run.
  dashboardDir = await mkdtemp(path.join(os.tmpdir(), 'tm-dash-'));
  await writeFile(path.join(dashboardDir, 'index.html'), '<!doctype html><title>TokenMind</title>');
});

afterAll(async () => {
  await cli('demo', 'stop');
  await cli('daemon', 'stop');
  await rm(home, { recursive: true, force: true });
  await rm(project, { recursive: true, force: true });
  await rm(dashboardDir, { recursive: true, force: true });
});

describe('daemon and CLI, end to end', () => {
  it('doctor reports the daemon as not running before start', async () => {
    const r = await cli('doctor', '--json');
    expect(r.code).toBe(1);
    const report = JSON.parse(r.stdout);
    expect(report.results.find((x: { id: string }) => x.id === 'daemon.process').status).toBe('fail');
    expect(report.results.filter((x: { status: string }) => x.status === 'pass').map((x: { id: string }) => x.id)).toContain('storage.fts5');
  });

  it('starts once, idempotently, with owner-only files', async () => {
    const first = await cli('daemon', 'start');
    expect(first.code, first.stdout + first.stderr).toBe(0);
    const second = await cli('daemon', 'start', '--json');
    expect(JSON.parse(second.stdout).detail).toBe('already running');
    expect((await stat(home)).mode & 0o077).toBe(0);
    expect((await stat(path.join(home, 'auth-token'))).mode & 0o077).toBe(0);
  });

  it('doctor passes daemon checks and warns that no events arrived yet', async () => {
    const r = await cli('doctor', '--json');
    const byId = Object.fromEntries(JSON.parse(r.stdout).results.map((x: { id: string; status: string }) => [x.id, x.status]));
    expect(byId).toMatchObject({ 'daemon.process': 'pass', 'daemon.health': 'pass', 'daemon.auth': 'pass', 'storage.database': 'pass', 'auth.token': 'pass', 'events.received': 'warn', 'plugin.installed': 'warn', 'plugin.hooks': 'skip', 'memory.fixture': 'pass', 'checkpoint.engine': 'pass', statusline: 'warn' });
    expect(r.code).toBe(0);
  });

  it('ingests a hook event, then status and doctor reflect it', async () => {
    const { port } = await daemonInfo();
    const token = (await readFile(path.join(home, 'auth-token'), 'utf8')).trim();
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/events`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        eventId: randomUUID(),
        source: 'claude-code-hook',
        hookEventName: 'SessionStart',
        occurredAt: new Date().toISOString(),
        payload: { session_id: 'it-1', cwd: project, hook_event_name: 'SessionStart', source: 'startup' },
      }),
    });
    expect(res.status).toBe(201);

    const status = JSON.parse((await cli('status', '--json')).stdout);
    expect(status.activeSessions).toHaveLength(1);
    expect(status.activeSessions[0]).toMatchObject({ providerSessionId: 'it-1', state: 'ACTIVE', startSource: 'startup' });
    expect(status.telemetry.contextOccupancy).toBe('unknown');

    const doctor = JSON.parse((await cli('doctor', '--json')).stdout);
    expect(doctor.results.find((x: { id: string }) => x.id === 'events.received').status).toBe('pass');

    const human = (await cli('status')).stdout;
    expect(human).toContain('Active sessions:');
  });

  it('attaches and lists a project folder', async () => {
    const r = await cli('attach', project, '--name', 'Fixture');
    expect(r.stdout).toMatch(/Already attached|Attached/);
    const list = JSON.parse((await cli('projects', '--json')).stdout);
    expect(list.projects.map((p: { rootPath: string }) => p.rootPath)).toContain(project);
  });

  it('checkpoint, handoff and continuation work from the project folder', async () => {
    const env = { TOKENMIND_PROJECT_DIR: project, TOKENMIND_CLAUDE_SESSION_ID: 'it-1' };
    const inProject = (...args: string[]) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(process.execPath, [CLI, ...args], { env: { ...process.env, TOKENMIND_HOME: home, ...env }, timeout: 20_000 }, (err, stdout, stderr) => {
          resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
        });
      });
    const ck = await inProject('checkpoint');
    expect(ck.code, ck.stderr).toBe(0);
    expect(ck.stdout).toMatch(/^Checkpoint ckpt_\w+ saved for session #1 /);
    const text = await inProject('continuation');
    expect(text.stdout).toMatch(/^<tokenmind-continuation kind="handoff" project="/);
    const ho = await inProject('handoff');
    expect(ho.stdout).toContain('Run /clear in this session');
    expect((await inProject('handoff', 'cancel')).stdout).toContain('handoff cancelled');
    expect((await inProject('handoff', 'later')).code).toBe(2);
  });

  it('secret get feeds a pipe the value Secret Shield stored, and reveal and list never print it to a tool', async () => {
    const info = await daemonInfo();
    const token = (await readFile(path.join(home, 'auth-token'), 'utf8')).trim();
    const reg = await fetch(`http://127.0.0.1:${info.port}/api/v1/shield/register`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: project, values: [{ value: 'made-up-db-pass-42', kind: 'db_password', category: 'secret' }] }),
    });
    expect(((await reg.json()) as { refs: Array<{ n: number }> }).refs[0]?.n).toBe(1);
    const inProject = (...args: string[]) =>
      new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(process.execPath, [CLI, ...args], { env: { ...process.env, TOKENMIND_HOME: home, TOKENMIND_PROJECT_DIR: project }, timeout: 20_000 }, (err, stdout, stderr) => {
          resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
        });
      });
    const got = await inProject('secret', 'get', '⟦secret:db_password#1⟧');
    expect(got.code, got.stderr).toBe(0);
    expect(got.stdout).toBe('made-up-db-pass-42');
    const shown = await inProject('secret', 'reveal', 'db_password#1');
    expect(shown.code).toBe(2);
    expect(shown.stdout).not.toContain('made-up');
    const list = await inProject('secret', 'list');
    expect(list.stdout).toContain('db_password');
    expect(list.stdout).not.toContain('made-up');
    expect((await inProject('secret', 'get', 'db_password#s1')).code).toBe(1);
    expect((await inProject('secret', 'forget', '1')).stdout).toContain('Forgot 1');
  });

  it('survives a restart with data intact, then stops cleanly', async () => {
    const restart = await cli('daemon', 'restart');
    expect(restart.code, restart.stdout + restart.stderr).toBe(0);
    const status = JSON.parse((await cli('status', '--json')).stdout);
    expect(status.projects.total).toBe(1);
    const stop = await cli('daemon', 'stop');
    expect(stop.stdout).toMatch(/stopped pid/);
    expect((await cli('daemon', 'status')).code).toBe(3);
  });
});

describe('dashboard and demo commands', () => {
  it('dashboard --print gives a one-time sign-in link that works exactly once', async () => {
    await cli('daemon', 'start');
    const built = await cli('dashboard', '--print', '--json');
    expect(built.code, built.stdout + built.stderr).toBe(0);
    const { url } = JSON.parse(built.stdout) as { url: string };
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#auth=[\w-]{20,}$/);
    const base = url.split('/#')[0]!;
    const code = decodeURIComponent(url.split('#auth=')[1]!);
    const ok = await fetch(`${base}/api/v1/auth/exchange`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict/);
    const again = await fetch(`${base}/api/v1/auth/exchange`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    expect(again.status).toBe(401);
  });

  it('dashboard says how to build it when no build is present', async () => {
    const empty = await mkdtemp(path.join(os.tmpdir(), 'tm-nodash-'));
    await cli('daemon', 'stop');
    const start = await new Promise<number>((resolve) =>
      execFile(process.execPath, [CLI, 'daemon', 'start'], { env: { ...process.env, TOKENMIND_HOME: home, TOKENMIND_PORT: '0', TOKENMIND_DASHBOARD_DIR: empty } }, (err) => resolve(err ? 1 : 0)),
    );
    expect(start).toBe(0);
    const r = await cli('dashboard', '--print', '--json');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stdout).reason).toBe('not_built');
    await cli('daemon', 'stop');
    await cli('daemon', 'start');
    await rm(empty, { recursive: true, force: true });
  });

  it('demo runs a separate daemon on its own data directory and never touches the real database', async () => {
    const before = await cli('projects', '--json');
    const realProjects = JSON.parse(before.stdout).projects.length;
    const r = await cli('demo', 'start', '--json');
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const demo = JSON.parse(r.stdout) as { dataDir: string; daemon: { url: string; pid: number }; seeded: { events: number; skipped: boolean } };
    expect(demo.dataDir).toBe(path.join(home, 'demo'));
    expect(demo.seeded.events).toBeGreaterThan(5);
    expect(demo.daemon.pid).not.toBe((await daemonInfo()).pid);
    await stat(path.join(home, 'demo', 'DEMO'));

    const token = (await readFile(path.join(home, 'demo', 'auth-token'), 'utf8')).trim();
    const status = await (await fetch(`${demo.daemon.url}/api/v1/status`, { headers: { authorization: `Bearer ${token}` } })).json();
    expect(status.demo).toBe(true);
    const after = await cli('projects', '--json');
    expect(JSON.parse(after.stdout).projects.length).toBe(realProjects);

    const again = await cli('demo', 'start', '--json');
    expect(JSON.parse(again.stdout).seeded.skipped).toBe(true);
    expect((await cli('demo', 'stop')).code).toBe(0);
  });
});
