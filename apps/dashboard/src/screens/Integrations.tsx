import { Play } from 'lucide-react';
import { actions, useAction, useCapabilities, useDiagnosticsLatest, useStatus } from '../api/hooks.ts';
import type { CheckResult } from '../api/types.ts';
import { Badge, Button, cellClass, Empty, Fields, InlineError, Mono, PageHeader, Panel, QueryView, rowClass, stateTone, Table } from '../components/ui.tsx';
import { ago, label } from '../lib/format.ts';

const FUTURE_ADAPTERS = ['Gemini CLI', 'Codex CLI', 'SyntAx'];

export function Integrations() {
  const caps = useCapabilities();
  const status = useStatus();
  const diag = useDiagnosticsLatest();
  const run = useAction(actions.runDiagnostics, [['diagnostics'], ['status']]);
  const results: CheckResult[] = diag.data?.latest?.results ?? [];
  const byId = Object.fromEntries(results.map((r) => [r.id, r]));
  const cli = byId['claude.cli'];
  const plugin = byId['plugin.installed'];
  const statusLine = byId['statusline'];

  return (
    <div className="space-y-3 p-4">
      <PageHeader
        title="Integrations"
        description={
          <>
            Mode: <Badge tone="accent">native</Badge> TokenMind observes Claude Code through plugin hooks and suggests actions. Managed mode (TokenMind drives sessions with an API key) is not available yet.
          </>
        }
        actions={
          <Button variant="primary" icon={<Play size={13} aria-hidden />} busy={run.isPending} onClick={() => run.mutate(undefined)}>
            Run diagnostics
          </Button>
        }
      />
      <InlineError error={run.error} />

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Claude Code">
          <Fields
            rows={[
              ['CLI', cli ? <><Badge tone={stateTone(cli.status)}>{cli.status}</Badge> {cli.message}</> : <span className="text-muted">run diagnostics</span>],
              ['Plugin', plugin ? <><Badge tone={stateTone(plugin.status)}>{plugin.status}</Badge> {plugin.message}</> : <span className="text-muted">run diagnostics</span>],
              ['Status line', statusLine ? <><Badge tone={stateTone(statusLine.status)}>{statusLine.status}</Badge> {statusLine.message}</> : <span className="text-muted">run diagnostics</span>],
              ['MCP server', <span className="text-muted">bundled in the plugin; starts with each Claude Code session (search_memory, get_project_context, list_sessions, record_decision)</span>],
              ['Authentication', 'Claude Code uses its own login. TokenMind never reads, stores or shows your credentials.'],
            ]}
          />
        </Panel>
        <Panel title="Hook health">
          <QueryView q={status}>
            {(s) =>
              Object.keys(s.events.byHook).length === 0 ? (
                <Empty title="No hook events received">Start Claude Code with the TokenMind plugin (see README, "Claude Code plugin").</Empty>
              ) : (
                <Fields rows={[['Last event', ago(s.events.lastEventAt)], ...Object.entries(s.events.byHook).map(([h, n]): [string, string] => [h, `${n} received`])]} />
              )
            }
          </QueryView>
        </Panel>
      </div>

      <Panel title={diag.data?.latest ? `Doctor results · ${ago(diag.data.latest.ranAt)}` : 'Doctor results'} bodyClass="p-0">
        <QueryView q={diag}>
          {(d) =>
            !d.latest ? (
              <Empty title="No diagnostics run yet">
                Click Run diagnostics, or run <Mono>tokenmind doctor</Mono> in a terminal.
              </Empty>
            ) : (
              <Table label="Diagnostic checks" head={['Check', 'Result', 'Details', 'Fix', 'Time']}>
                {d.latest.results.map((r) => (
                  <tr key={r.id} className={rowClass}>
                    <td className={`${cellClass} font-mono text-[12px]`}>{r.id}</td>
                    <td className={cellClass}>
                      <Badge tone={stateTone(r.status)}>{r.status}</Badge>
                    </td>
                    <td className={cellClass}>{r.message}</td>
                    <td className={`${cellClass} text-muted`}>{r.fix ?? '—'}</td>
                    <td className={`${cellClass} font-mono text-[12px] text-muted`}>{r.durationMs}ms</td>
                  </tr>
                ))}
              </Table>
            )
          }
        </QueryView>
      </Panel>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Validation gates">
          <Fields
            rows={[
              ['Self-test', <Badge>not run</Badge>],
              ['Simulation', <Badge>not run</Badge>],
              ['Smoke test', <Badge>not run</Badge>],
              ['Automatic mode', <Badge tone="warn">locked</Badge>],
            ]}
          />
          <p className="mt-2 text-[12px] text-muted">Automatic handoff stays locked until all three gates pass (validation engine, Phase 4 to 7).</p>
        </Panel>
        <Panel title="Capabilities">
          <QueryView q={caps}>
            {(c) => (
              <div className="space-y-3">
                {c.adapters.map((a) => (
                  <div key={a.id}>
                    <div className="mb-1 font-medium">{a.displayName}</div>
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(a.capabilities).map(([k, v]) => (
                        <Badge key={k} tone={v ? 'ok' : 'neutral'} title={v ? 'Supported' : 'Not supported'}>
                          {v ? '✓' : '✗'} {label(k.replace(/([A-Z])/g, '_$1').toLowerCase())}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
                <div>
                  <div className="mb-1 font-medium">Features</div>
                  <Fields rows={Object.entries(c.features).map(([k, v]): [string, React.ReactNode] => [label(k.replace(/([A-Z])/g, '_$1').toLowerCase()), v === 'available' ? <Badge tone="ok">available</Badge> : <span className="text-muted">{v}</span>])} />
                </div>
              </div>
            )}
          </QueryView>
        </Panel>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Other providers">
          <ul className="space-y-1">
            {FUTURE_ADAPTERS.map((a) => (
              <li key={a} className="flex items-center justify-between">
                {a} <Badge>unavailable</Badge>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Install and uninstall">
          <ol className="list-decimal space-y-1 pl-4">
            <li>
              Start the service: <Mono>tokenmind daemon start</Mono>
            </li>
            <li>
              Try the plugin for one session: <Mono>claude --plugin-dir plugins/claude-code</Mono> (nothing is installed)
            </li>
            <li>
              Optional status line: <Mono>tokenmind statusline install</Mono> shows the change; add <Mono>--yes</Mono> to apply
            </li>
            <li>
              Check everything: <Mono>tokenmind doctor</Mono>
            </li>
          </ol>
          <p className="mt-2 text-[12px] text-muted">
            To uninstall, stop the service with <Mono>tokenmind daemon stop</Mono> and remove the data folder shown in Settings. Your projects are never modified.
          </p>
        </Panel>
      </div>
    </div>
  );
}
