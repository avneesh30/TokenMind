import { useState } from 'react';
import { useAnalytics, useProjectFloor, type FloorAnswer } from '../api/hooks.ts';
import { Badge, Bars, Empty, Fields, inputClass, PageHeader, Panel, QueryView, Stat } from '../components/ui.tsx';
import { useProject } from '../lib/project.tsx';

export function Analytics() {
  const { projectId, project } = useProject();
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const [days, setDays] = useState(14);
  const q = useAnalytics(scope === 'project' ? projectId : null, days);
  const floor = useProjectFloor(projectId);

  return (
    <div className="space-y-3 p-4">
      <PageHeader
        title="Analytics"
        description="Measured values only. Anything estimated is labeled. Savings are never shown without a documented baseline."
        actions={
          <>
            <select aria-label="Scope" className={`${inputClass} w-auto`} value={scope} onChange={(e) => setScope(e.target.value as 'project' | 'all')}>
              <option value="project">{project?.displayName ?? 'Current project'}</option>
              <option value="all">All projects</option>
            </select>
            <select aria-label="Date range" className={`${inputClass} w-auto`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={1}>Last 24 hours</option>
              <option value={7}>Last 7 days</option>
              <option value={14}>Last 14 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
          </>
        }
      />
      <QueryView q={q}>
        {(d) => {
          const total = d.events.byDay.reduce((a, r) => a + r.events, 0);
          const compactions = d.events.byHook.filter((h) => h.hook === 'PreCompact').reduce((a, h) => a + h.events, 0);
          const failures = d.events.byHook.filter((h) => h.hook === 'PostToolUseFailure' || h.hook === 'StopFailure').reduce((a, h) => a + h.events, 0);
          return (
            <>
              <Panel>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  <Stat label="Hook events" value={total} hint={<Badge tone="ok">measured</Badge>} />
                  <Stat label="Sessions" value={d.events.sessions.total} hint={`${d.events.sessions.ended} ended`} />
                  <Stat label="Compactions" value={compactions} hint="PreCompact events" />
                  <Stat label="Tool failures" value={failures} tone={failures > 0 ? 'warn' : undefined} />
                  <Stat label="Tokens" value="—" hint={d.usage.status === 'measured' ? `${d.usage.samples} samples` : 'no source connected'} />
                  <Stat label="TokenMind overhead" value="—" hint="needs measured usage" />
                </div>
              </Panel>
              <div className="grid gap-3 lg:grid-cols-2">
                <Panel title="Events per day (UTC)">
                  {d.events.byDay.length ? <Bars label="Events per day" rows={d.events.byDay.map((r) => ({ key: r.day, value: r.events }))} /> : <Empty title="No events in this range" />}
                </Panel>
                <Panel title="Events by hook">
                  {d.events.byHook.length ? <Bars label="Events by hook" rows={d.events.byHook.map((r) => ({ key: r.hook, value: r.events }))} /> : <Empty title="No events in this range" />}
                </Panel>
                <Panel title="Token usage">
                  <Empty title={d.usage.status === 'measured' ? 'Usage recorded' : 'No usage source connected'}>
                    Input, output and cache tokens appear when the status line or OpenTelemetry (Phase 7) reports them. Transcript-derived numbers will be labeled as a fallback.
                  </Empty>
                </Panel>
                <Panel title="Savings">
                  <Empty title="Not reported">No comparison baseline has been run. A benchmark against plain Claude Code on the same tasks (Phase 8) is required before any saving is shown.</Empty>
                </Panel>
              </div>
              {floor.data ? <FloorPanel f={floor.data} project={project?.displayName ?? 'this project'} /> : null}
              <Panel title="Methodology">
                <Fields
                  rows={[
                    ['Sources', d.usage.sources.length ? d.usage.sources.join(', ') : 'stored hook events only'],
                    ['Method', d.methodology],
                    ['Plan limits', 'Starting a new session does not reset your plan or rate limits. TokenMind never shows remaining subscription usage it cannot measure.'],
                  ]}
                />
              </Panel>
            </>
          );
        }}
      </QueryView>
    </div>
  );
}

const tok = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString('en-US'));

/** What every request carries before the conversation, by source, and which sources the work used. */
function FloorPanel({ f, project }: { f: FloorAnswer; project: string }) {
  if (f.state === 'unknown') {
    return (
      <Panel title="Fixed load per request">
        <Empty title="Unknown">{f.reason}</Empty>
      </Panel>
    );
  }
  const groups = [
    { key: 'yours', title: 'Added by you' },
    { key: 'app', title: 'Claude app features' },
    { key: 'core', title: 'Claude Code itself' },
  ] as const;
  return (
    <Panel title={`Fixed load per request · ${project}`}>
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Every request carries" value={`~${tok(f.totalTokens)}`} hint={<Badge tone="warn">estimated</Badge>} />
        <Stat label="Measured first request" value={f.firstRequest ? tok(f.firstRequest) : 'unknown'} hint={<Badge tone="ok">measured</Badge>} />
        <Stat label="Yours, not used" value={`~${tok(f.unusedTokens)}`} tone={f.unusedTokens > 0 ? 'warn' : undefined} hint="per request" />
        <Stat label="Sessions read" value={f.sessionsRead} hint={`${f.requests.toLocaleString('en-US')} requests`} />
      </div>
      {groups.map((g) => {
        const rows = f.rows.filter((r) => r.group === g.key);
        if (!rows.length) return null;
        return (
          <section key={g.key} className="mb-3">
            <h3 className="mb-1 font-semibold">{g.title}</h3>
            <table className="w-full text-[12px]">
              <tbody>
                {rows.map((r) => (
                  <tr key={r.source} className="border-t border-line">
                    <td className="w-20 py-0.5 pr-2 text-right tabular-nums">~{tok(r.tokens)}</td>
                    <td className="py-0.5">{r.label}</td>
                    <td className="py-0.5 text-right">
                      {r.group === 'core' ? null : r.uses ? <span className="text-muted">used {r.uses}× in {r.sessionsUsedIn}</span> : <Badge tone="warn">not used</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      <ul className="space-y-0.5 text-[12px] text-muted">
        {f.notes.map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
    </Panel>
  );
}
