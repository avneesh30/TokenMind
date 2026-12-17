#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { DaemonClient, demoDataDir, runtimePaths, serviceLayout, TOKENMIND_VERSION } from '@tokenmind/core';
import { formatDoctor, runDoctor } from '@tokenmind/diagnostics';
import { Store } from '@tokenmind/storage';
import { daemonState, startDaemon, stopDaemon } from './daemon-control.ts';
import { dashboardBuilt, dashboardUrl, DEV_DASHBOARD_URL, openInBrowser } from './dashboard.ts';
import { prepareDemoDir, seedDemo } from './demo.ts';
import { checkpointCmd, continuationCmd, handoffCmd } from './commands/handoff.ts';
import { contextCmd, invocationDir, logsCmd, memoryCmd, sessionsCmd } from './commands/project.ts';
import { floorCmd, ledgerCmd } from './commands/ledger.ts';
import { readHidden, secretCmd } from './commands/secret.ts';
import { applyStatusLine, describePlan, planStatusLine } from './statusline.ts';

const HELP = `TokenMind ${TOKENMIND_VERSION}: zero-token status and diagnostics for Claude Code sessions.

Usage: tokenmind <command> [options]

Commands
  status                 Daemon, projects, active sessions and last event
  doctor                 Run every local health check (no model calls)
  daemon start|stop|status|restart
  attach <path> [--name <label>]
                         Attach a project folder
  projects               List attached projects
  context                Context occupancy of this folder's active session
  sessions               Recent sessions of this folder's project
  logs                   Recent events and hook errors
  memory search <words>  Search this project's memory
  secret get|reveal|list|forget [ref], secret add [kind]
                         Values Secret Shield hid from the model: get feeds a command
                         ($(tokenmind secret get 3)), reveal shows you, list never shows values;
                         add teaches it one it missed, typed on your terminal
  ledger                 This session's token ledger and accuracy signals, read from its transcript
  floor                  The fixed load every request carries, by connector and plugin, and which ones you used
  checkpoint             Save a checkpoint of this session now (events and git, no model)
  handoff [cancel]       Get this task ready to continue after /clear, or call that off
  continuation [id]      Print the continuation packet of the latest (or given) checkpoint
  statusline install|uninstall|status [--yes]
                         Add the TokenMind line to Claude Code's status line. Shows the
                         change and writes it only with --yes; an existing line is kept
  dashboard [--print] [--dev]
                         Open the dashboard, signed in (--print shows the URL instead;
                         --dev uses the Vite dev server on port 5173)
  demo start|stop|dashboard
                         Sample data in a separate demo data folder, clearly labeled
  db migrate             Apply database migrations

Options
  --json                 Machine-readable output
  -h, --help             Show this help
  -v, --version          Show the version

None of these commands call a model or consume tokens.`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      name: { type: 'string' },
      print: { type: 'boolean', default: false },
      dev: { type: 'boolean', default: false },
      yes: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  const paths = runtimePaths();
  const out = (human: string, data: unknown) => console.log(values.json ? JSON.stringify(data, null, 2) : human);
  const [cmd, sub] = positionals;

  if (values.version) return (console.log(TOKENMIND_VERSION), 0);
  if (values.help || !cmd || cmd === 'help') return (console.log(HELP), cmd || values.help ? 0 : 1);

  switch (cmd) {
    case 'doctor': {
      const report = await runDoctor({ paths, claudeBinary: process.env.TOKENMIND_CLAUDE_BIN, pluginDir: serviceLayout().pluginDir ?? undefined });
      out(formatDoctor(report), report);
      return report.ok ? 0 : 1;
    }

    case 'daemon': {
      if (sub === 'start') {
        const s = await startDaemon(paths);
        out(s.running ? `TokenMind daemon ${s.detail}: ${s.url} (pid ${s.pid})` : `TokenMind daemon failed to start: ${s.detail}`, s);
        return s.running ? 0 : 1;
      }
      if (sub === 'stop') {
        const r = await stopDaemon(paths);
        out(r.detail, r);
        return r.stopped || r.detail === 'not running' ? 0 : 1;
      }
      if (sub === 'restart') {
        await stopDaemon(paths);
        const s = await startDaemon(paths);
        out(s.running ? `TokenMind daemon restarted: ${s.url} (pid ${s.pid})` : `restart failed: ${s.detail}`, s);
        return s.running ? 0 : 1;
      }
      if (sub === 'status' || sub === undefined) {
        const s = await daemonState(paths);
        out(s.running ? `running · ${s.url} · pid ${s.pid} · v${s.version}` : `not running (${s.detail})`, s);
        return s.running ? 0 : 3;
      }
      console.error(`Unknown daemon command: ${sub}`);
      return 2;
    }

    case 'status': {
      const s = await daemonState(paths);
      if (!s.running) {
        out(`TokenMind: daemon not running (${s.detail}). Run \`tokenmind daemon start\`.`, { daemon: s });
        return 3;
      }
      const client = (await DaemonClient.fromPaths(paths))!;
      const r = await client.request<StatusBody>('GET', '/api/v1/status');
      if (!r.ok) {
        out(`TokenMind: status request failed (HTTP ${r.status})`, r.body);
        return 1;
      }
      out(formatStatus(r.body, s.url!), r.body);
      return 0;
    }

    case 'attach': {
      const target = sub;
      if (!target) return (console.error('Usage: tokenmind attach <path> [--name <label>]'), 2);
      const client = await requireDaemon(paths);
      if (!client) return 3;
      const path = await import('node:path');
      const r = await client.request<{ project?: { id: string; displayName: string; rootPath: string }; created?: boolean; error?: { message: string } }>('POST', '/api/v1/projects', {
        body: { path: path.resolve(invocationDir(), target), ...(values.name ? { displayName: values.name } : {}) },
      });
      if (!r.ok) return (out(`attach failed: ${r.body.error?.message ?? r.status}`, r.body), 1);
      out(`${r.body.created ? 'Attached' : 'Already attached'}: ${r.body.project!.displayName} (${r.body.project!.rootPath})`, r.body);
      return 0;
    }

    case 'projects': {
      const client = await requireDaemon(paths);
      if (!client) return 3;
      const r = await client.request<{ projects: Array<{ id: string; displayName: string; rootPath: string; status: string; lastActivityAt: string | null; memoryCount: number }> }>('GET', '/api/v1/projects');
      const rows = r.body.projects.map((p) => `  ${p.status === 'attached' ? '●' : '○'} ${p.displayName}  ${p.rootPath}  memory ${p.memoryCount}  last ${p.lastActivityAt ?? 'never'}`);
      out(rows.length ? ['Projects', ...rows].join('\n') : 'No projects attached yet.', r.body);
      return 0;
    }

    case 'dashboard': {
      const client = await requireDaemon(paths);
      if (!client) return 3;
      return openDashboard(client, values.print, values.dev, out);
    }

    case 'demo': {
      const demo = runtimePaths(demoDataDir(paths.dataDir));
      if (sub === 'stop') {
        const r = await stopDaemon(demo);
        out(`demo: ${r.detail}`, r);
        return 0;
      }
      if (sub !== 'start' && sub !== 'dashboard') return (console.error('Usage: tokenmind demo start|stop|dashboard'), 2);
      const projectDir = await prepareDemoDir(demo);
      const s = await startDaemon(demo, 8000, { ...process.env, TOKENMIND_HOME: demo.dataDir, TOKENMIND_PORT: '0' });
      if (!s.running) return (out(`demo daemon failed to start: ${s.detail}`, s), 1);
      const client = (await DaemonClient.fromPaths(demo))!;
      const seeded = await seedDemo(client, projectDir);
      if (sub === 'start') {
        out(
          `Demo daemon ${s.detail} at ${s.url} with data in ${demo.dataDir}${seeded.skipped ? ' (existing demo data kept)' : ` (${seeded.events} events, ${seeded.memory} memory records)`}.\nOpen it with \`tokenmind demo dashboard\`; stop it with \`tokenmind demo stop\`.`,
          { daemon: s, dataDir: demo.dataDir, seeded },
        );
        return 0;
      }
      return openDashboard(client, values.print, values.dev, out);
    }

    case 'checkpoint':
    case 'handoff':
    case 'continuation': {
      const client = await requireDaemon(paths);
      if (!client) return 3;
      if (cmd === 'checkpoint') return checkpointCmd(client, out);
      if (cmd === 'handoff') return handoffCmd(client, sub, out);
      return continuationCmd(client, sub, out);
    }

    case 'ledger':
    case 'floor': {
      const client = await requireDaemon(paths);
      if (!client) return 3;
      return cmd === 'ledger' ? ledgerCmd(client, out) : floorCmd(client, out);
    }

    case 'context':
    case 'sessions':
    case 'logs':
    case 'memory': {
      const client = await requireDaemon(paths);
      if (!client) return 3;
      if (cmd === 'context') return contextCmd(client, out);
      if (cmd === 'sessions') return sessionsCmd(client, out);
      if (cmd === 'logs') return logsCmd(client, paths, out);
      return memoryCmd(client, sub, positionals.slice(2).join(' '), out);
    }

    case 'secret': {
      const client = await requireDaemon(paths);
      if (!client) return 3;
      return secretCmd(client, sub, positionals[2], values.all, out, { stdin: Boolean(process.stdin.isTTY), stdout: Boolean(process.stdout.isTTY), readHidden }, (s) => process.stdout.write(s));
    }

    case 'statusline': {
      if (sub === 'status' || sub === undefined) {
        const plan = await planStatusLine(paths, 'install');
        out(plan.installed ? describePlan(plan) : `Not installed. ${plan.current ? `Current status line: ${plan.current.command ?? '(non-command)'}` : 'No status line configured.'} Run \`tokenmind statusline install\` to see the change.`, plan);
        return 0;
      }
      if (sub !== 'install' && sub !== 'uninstall') return (console.error('Usage: tokenmind statusline install|uninstall|status [--yes]'), 2);
      const plan = await planStatusLine(paths, sub);
      if (plan.action === 'already_installed' || plan.action === 'not_installed') return (out(describePlan(plan), plan), 0);
      if (!values.yes) {
        out(`${describePlan(plan)}\n\nNothing was changed. Run again with --yes to apply.`, { ...plan, applied: false });
        return 0;
      }
      const r = await applyStatusLine(paths, plan);
      out(`${sub === 'install' ? 'Installed' : 'Removed'} the TokenMind status line in ${plan.settingsPath}.${r.backup ? ` Backup: ${r.backup}` : ''} Claude Code picks it up on its next refresh.`, { ...plan, applied: true, backup: r.backup });
      return 0;
    }

    case 'db': {
      if (sub !== 'migrate') return (console.error('Usage: tokenmind db migrate'), 2);
      const { ensureDataDir } = await import('@tokenmind/core');
      await ensureDataDir(paths);
      const store = Store.open(paths.dbPath);
      const v = store.schemaVersion();
      store.close();
      out(`Database at schema v${v} (${paths.dbPath})`, { schemaVersion: v, path: paths.dbPath });
      return 0;
    }

    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
}

interface StatusBody {
  daemon: { version: string; uptimeMs: number; pid: number };
  projects: { total: number; attached: number };
  activeSessions: Array<{ id: string; projectName: string; state: string; model: string | null; eventCount: number; lastEventAt: string | null; providerSessionId: string }>;
  events: { lastSeq: number; lastEventAt: string | null };
  telemetry: { contextOccupancy: string; reason: string };
}

function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}

function formatStatus(b: StatusBody, url: string): string {
  const lines = [
    `TokenMind v${b.daemon.version} · daemon ${url} · pid ${b.daemon.pid} · up ${Math.round(b.daemon.uptimeMs / 1000)}s`,
    `Projects: ${b.projects.attached} attached / ${b.projects.total} total · events: ${b.events.lastSeq} · last event ${ago(b.events.lastEventAt)}`,
    `Context: ${b.telemetry.contextOccupancy} (${b.telemetry.reason})`,
  ];
  if (b.activeSessions.length === 0) lines.push('Active sessions: none');
  else {
    lines.push('Active sessions:');
    for (const s of b.activeSessions) lines.push(`  ${s.projectName} · ${s.state} · ${s.model ?? 'model unknown'} · ev ${s.eventCount} · ${ago(s.lastEventAt)}`);
  }
  return lines.join('\n');
}

async function openDashboard(client: DaemonClient, print: boolean, dev: boolean, out: (human: string, data: unknown) => void): Promise<number> {
  if (!dev && !(await dashboardBuilt(client))) {
    out('The dashboard is not built yet. Run `pnpm build`, or use `--dev` with `pnpm dev:dashboard`.', { ok: false, reason: 'not_built' });
    return 1;
  }
  const url = await dashboardUrl(client, dev ? DEV_DASHBOARD_URL : client.baseUrl);
  if (print) {
    out(`${url}\n(one-time sign-in link, valid for 60 seconds)`, { url, expiresInSeconds: 60 });
    return 0;
  }
  const opened = await openInBrowser(url);
  if (!opened) {
    out(`Could not open a browser. Open this one-time link within 60 seconds:\n${url}`, { url, opened: false });
    return 0;
  }
  out(`Opened the TokenMind dashboard (${dev ? DEV_DASHBOARD_URL : client.baseUrl}).`, { opened: true });
  return 0;
}

async function requireDaemon(paths: ReturnType<typeof runtimePaths>): Promise<DaemonClient | null> {
  const s = await daemonState(paths);
  if (!s.running) {
    console.error(`TokenMind daemon not running (${s.detail}). Run \`tokenmind daemon start\`.`);
    return null;
  }
  return DaemonClient.fromPaths(paths);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`tokenmind: ${(err as Error).message}`);
    process.exit(1);
  },
);
