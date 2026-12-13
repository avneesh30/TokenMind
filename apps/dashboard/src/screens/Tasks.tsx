import { useState } from 'react';
import { useCheckpoints, useEvents, useTasks } from '../api/hooks.ts';
import { CheckpointDrawer } from '../components/Continuation.tsx';
import { EventList } from '../components/EventList.tsx';
import { Badge, Button, cellClass, Empty, Mono, PageHeader, Panel, QueryView, rowClass, stateTone, Table } from '../components/ui.tsx';
import { ago, shortId } from '../lib/format.ts';
import { useProject } from '../lib/project.tsx';

export function Tasks() {
  const { projectId } = useProject();
  const tasks = useTasks(projectId);
  const checkpoints = useCheckpoints(projectId);
  const tools = useEvents({ projectId, limit: 100 });
  const [inspect, setInspect] = useState<string | null>(null);
  const toolEvents = (tools.data?.events ?? []).filter((e) => e.hookEventName === 'PostToolUse' || e.hookEventName === 'PostToolUseFailure').slice(0, 15);

  if (!projectId) {
    return (
      <div className="p-4">
        <PageHeader title="Tasks and recovery" />
        <Panel>
          <Empty title="No project selected">Attach a project first.</Empty>
        </Panel>
      </div>
    );
  }

  const failed = checkpoints.data?.checkpoints.filter((c) => c.status === 'invalid') ?? [];

  return (
    <div className="space-y-3 p-4">
      <PageHeader title="Tasks and recovery" description="Tasks come from checkpoints. Recovery options appear here when a handoff or successor session fails." />
      {failed.length > 0 && (
        <div role="alert" className="rounded-tm border border-warn bg-warn-soft px-3 py-2 text-warn">
          {failed.length} checkpoint{failed.length === 1 ? '' : 's'} failed validation and {failed.length === 1 ? 'was' : 'were'} not given to a new session. Inspect them below; files in your project are never changed by recovery.
        </div>
      )}
      <Panel title="Tasks" bodyClass="p-0">
        <QueryView q={tasks}>
          {(d) =>
            d.tasks.length === 0 ? (
              <Empty title="No tasks yet">{d.source}</Empty>
            ) : (
              <Table label="Tasks" head={['Task', 'Status', 'Next action', 'Requirements', 'Updated']}>
                {d.tasks.map((t) => (
                  <tr key={t.id} className={rowClass}>
                    <td className={`${cellClass} font-medium`}>{t.title}</td>
                    <td className={cellClass}>
                      <Badge tone={stateTone(t.status)}>{t.status}</Badge>
                    </td>
                    <td className={cellClass}>{t.nextAction ?? '—'}</td>
                    <td className={`${cellClass} text-muted`}>{t.requirements.length}</td>
                    <td className={`${cellClass} text-muted`}>{ago(t.updatedAt)}</td>
                  </tr>
                ))}
              </Table>
            )
          }
        </QueryView>
      </Panel>
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Checkpoint history" bodyClass="p-0">
          <QueryView q={checkpoints}>
            {(d) =>
              d.checkpoints.length === 0 ? (
                <Empty title="No checkpoints">Saved at the prepare threshold, before a /clear handoff, or with Checkpoint now on the Overview.</Empty>
              ) : (
                <Table label="Checkpoints" head={['Checkpoint', 'Session', 'Status', 'Created', 'Claimed', '']}>
                  {d.checkpoints.map((c) => (
                    <tr key={c.id} className={rowClass}>
                      <td className={cellClass}>
                        <Mono>{shortId(c.id)}</Mono>
                      </td>
                      <td className={cellClass}>
                        <Mono>{shortId(c.physicalSessionId)}</Mono>
                      </td>
                      <td className={cellClass}>
                        <Badge tone={stateTone(c.status)}>{c.status}</Badge>
                      </td>
                      <td className={`${cellClass} text-muted`}>{ago(c.createdAt)}</td>
                      <td className={`${cellClass} text-muted`}>{c.claimedAt ? ago(c.claimedAt) : '—'}</td>
                      <td className={cellClass}>
                        <Button onClick={() => setInspect(c.id)} aria-label={`Inspect checkpoint ${shortId(c.id)}`}>
                          Inspect
                        </Button>
                      </td>
                    </tr>
                  ))}
                </Table>
              )
            }
          </QueryView>
        </Panel>
        <Panel title="Recent tool activity" bodyClass="p-0">
          {toolEvents.length ? <EventList events={toolEvents} compact /> : <Empty title="No tool activity">Tool calls appear here once the plugin reports them.</Empty>}
        </Panel>
      </div>
      <Panel title="Why a handoff would wait">
        <p className="text-muted">
          A handoff only happens at a safe boundary: no tool running, no edit half-written, and the checkpoint saved and verified. With context telemetry unknown, TokenMind never starts one on its own.
        </p>
      </Panel>
      <CheckpointDrawer projectId={projectId} id={inspect} onClose={() => setInspect(null)} />
    </div>
  );
}
