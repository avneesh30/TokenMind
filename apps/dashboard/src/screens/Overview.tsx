import { ArrowRight, Pause, Plus, Save, SkipForward } from 'lucide-react';
import { useState } from 'react';
import { actions, useAction, useCheckpoints, useConversations, useDiagnosticsLatest, useEvents, useSessionDetail, useSessions, useSettings, useStatus } from '../api/hooks.ts';
import { EventList } from '../components/EventList.tsx';
import { Badge, Button, ConfirmDialog, cx, Empty, Field, Fields, InlineError, inputClass, Mono, PageHeader, Panel, QueryView, Stat, stateTone } from '../components/ui.tsx';
import type { ContextStatus } from '../api/types.ts';
import { ago, dateTime, label, shortId } from '../lib/format.ts';
import { useProject } from '../lib/project.tsx';
import { href } from '../lib/router.ts';

const LATER = 'Not available yet. TokenMind never reports an action it did not perform.';

export function Overview() {
  const { project, projectId } = useProject();
  const status = useStatus();
  const sessions = useSessions(projectId);
  const conversations = useConversations(projectId);
  const settings = useSettings(projectId);
  const checkpoints = useCheckpoints(projectId);
  const diag = useDiagnosticsLatest();
  const events = useEvents({ projectId, limit: 12 });
  const [newConv, setNewConv] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const checkpointNow = useAction(actions.checkpointNow, [['checkpoints'], ['sessions']]);
  const requestHandoff = useAction(actions.requestHandoff, [['checkpoints'], ['sessions']]);
  const cancelHandoff = useAction(actions.cancelHandoff, [['checkpoints'], ['sessions']]);

  const current = sessions.data?.sessions.find((s) => s.state !== 'ENDED' && s.state !== 'ARCHIVED_PREDECESSOR') ?? null;
  const currentContext = current ? status.data?.activeSessions.find((s) => s.id === current.id)?.context : undefined;
  const conversation = conversations.data?.conversations.find((c) => c.id === current?.logicalConversationId) ?? conversations.data?.conversations[0] ?? null;
  const detail = useSessionDetail(projectId, current?.id ?? null);
  const eff = settings.data?.effective;
  const lastCheckpoint = checkpoints.data?.checkpoints[0];
  const waiting = current ? ['PREPARING', 'CHECKPOINT_READY', 'WAITING_SAFE_BOUNDARY'].includes(current.state) : false;
  const actionError = checkpointNow.error ?? requestHandoff.error ?? cancelHandoff.error;
  const diagCounts = diag.data?.latest?.results.reduce<Record<string, number>>((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});

  return (
    <div className="p-4">
      <PageHeader
        title="Overview"
        description={project ? <>Project <span className="font-medium text-fg">{project.displayName}</span> · <Mono>{project.rootPath}</Mono></> : 'No project attached yet'}
        actions={
          <>
            <Button icon={<Plus size={13} aria-hidden />} onClick={() => setNewConv(true)} disabled={!projectId}>
              New conversation
            </Button>
            <Button
              icon={<Save size={13} aria-hidden />}
              disabled={!projectId || !current}
              busy={checkpointNow.isPending}
              title={current ? 'Save a checkpoint of the current session from its events and git (no model call)' : 'No live session'}
              onClick={() => current && projectId && checkpointNow.mutate({ projectId, sessionId: current.id }, { onSuccess: (d) => setNotice(`Checkpoint ${shortId(d.checkpoint.id)} saved (~${d.continuation?.tokens ?? 0} tokens of continuation).`) })}
            >
              Checkpoint now
            </Button>
            {waiting ? (
              <Button
                icon={<SkipForward size={13} aria-hidden />}
                busy={cancelHandoff.isPending}
                onClick={() => current && projectId && cancelHandoff.mutate({ projectId, sessionId: current.id }, { onSuccess: () => setNotice('Handoff cancelled. /clear now starts an empty session.') })}
              >
                Cancel handoff
              </Button>
            ) : (
              <Button
                icon={<SkipForward size={13} aria-hidden />}
                disabled={!projectId || !current}
                busy={requestHandoff.isPending}
                title={current ? 'Save a checkpoint and get the task ready to continue after /clear' : 'No live session'}
                onClick={() => current && projectId && requestHandoff.mutate({ projectId, sessionId: current.id }, { onSuccess: () => setNotice('Checkpoint saved. Run /clear in that Claude Code session to continue in a fresh context.') })}
              >
                Request handoff
              </Button>
            )}
            <Button icon={<Pause size={13} aria-hidden />} disabled title={LATER}>
              Pause management
            </Button>
          </>
        }
      />

      {notice && !actionError && (
        <div role="status" className="mb-3 rounded-tm border border-line bg-accent-soft px-3 py-2">
          {notice}
        </div>
      )}
      {actionError ? (
        <div className="mb-3">
          <InlineError error={actionError} />
        </div>
      ) : null}

      {!project && status.data && (
        <Panel className="mb-3">
          <Empty title="No project yet">
            Projects appear automatically when a Claude Code session starts with the TokenMind plugin, or attach one now with <Mono>tokenmind attach &lt;path&gt;</Mono> or from{' '}
            <a className="text-accent underline" href={href('projects')}>
              Projects
            </a>
            .
          </Empty>
        </Panel>
      )}

      <div className="grid gap-3 lg:grid-cols-3">
        <Panel title="Current session" className="lg:col-span-2">
          {current ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Conversation" value={conversation?.title ?? '—'} hint={conversation ? `${label(conversation.status)}` : undefined} />
                <Stat label="Session" value={<Mono>{shortId(current.id)}</Mono>} hint={`#${current.sequence} · ${current.startSource ?? 'unknown start'}`} />
                <Stat label="Model" value={current.model ?? 'unknown'} hint={current.provider} />
                <Stat label="State" value={<Badge tone={stateTone(current.state)}>{current.state}</Badge>} hint={`last event ${ago(current.lastEventAt)}`} />
              </div>
              <ContextBar prepare={eff?.prepareThreshold} handoff={eff?.handoffThreshold} context={currentContext} />
              <div>
                <div className="mb-1 text-[11px] tracking-wide text-muted uppercase">Timeline</div>
                {detail.data && detail.data.transitions.length > 0 ? (
                  <ol className="flex flex-wrap items-center gap-1">
                    <li>
                      <Badge>started {dateTime(current.startedAt)}</Badge>
                    </li>
                    {detail.data.transitions.map((t, i) => (
                      <li key={i} className="flex items-center gap-1">
                        <ArrowRight size={12} className="text-muted" aria-hidden />
                        <Badge tone={stateTone(t.to)} title={t.reason ?? t.event}>
                          {t.to}
                        </Badge>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-muted">Started {dateTime(current.startedAt)} · {current.eventCount} events · no state changes yet.</p>
                )}
              </div>
            </div>
          ) : (
            <Empty title="No active session">
              {project ? 'Start Claude Code in this project. Sessions register on their first hook event.' : 'Attach a project to see its sessions.'}
            </Empty>
          )}
        </Panel>

        <Panel title="Handoff">
          <Fields
            rows={[
              ['Auto-handoff', eff ? (eff.autoHandoff ? <Badge tone="warn">on</Badge> : <Badge>off · suggest only</Badge>) : '—'],
              ['Auto compact', eff ? (eff.autoCompact ? <Badge tone="ok">on · at {eff.handoffThreshold}%</Badge> : <Badge>off</Badge>) : '—'],
              ['Prepare at', eff ? `${eff.prepareThreshold}%` : '—'],
              ['Hand off at', eff ? `${eff.handoffThreshold}%` : '—'],
              ['Checkpoint', lastCheckpoint ? <><Badge tone={stateTone(lastCheckpoint.status)}>{lastCheckpoint.status}</Badge> {ago(lastCheckpoint.createdAt)}</> : <span className="text-muted">none yet</span>],
              [
                'Recommendation',
                <span className="text-muted">
                  {current?.state === 'WAITING_SAFE_BOUNDARY'
                    ? 'nothing to do: after compaction TokenMind restores the task (or run /clear for a fresh context)'
                    : current?.state === 'CHECKPOINT_READY'
                      ? 'checkpoint ready; the task is restored after compaction'
                      : currentContext?.state === 'measured'
                        ? 'none: below the prepare threshold'
                        : 'none: context telemetry is not measured, so the policy takes no action.'}
                </span>,
              ],
            ]}
          />
        </Panel>

        <Panel title="Usage (this session)">
          <Fields
            rows={[
              [
                'Measured tokens',
                <span className="text-muted">
                  {currentContext?.percent != null ? `context ${currentContext.percent}% (status line); per-turn totals are not aggregated yet` : 'no source connected'}
                </span>,
              ],
              ['TokenMind overhead', <span className="text-muted">unknown until usage is measured</span>],
              [
                'Injected by TokenMind',
                detail.data?.injections ? (
                  detail.data.injections.tokensEstimate > 0 ? (
                    `~${detail.data.injections.tokensEstimate} tokens (estimate) · ${detail.data.injections.kinds.join(', ')}${detail.data.injections.compactionRestores ? ` · task restored after ${detail.data.injections.compactionRestores} compaction${detail.data.injections.compactionRestores === 1 ? '' : 's'}` : ''}`
                  ) : (
                    <span className="text-muted">nothing in this session</span>
                  )
                ) : (
                  <span className="text-muted">unknown</span>
                ),
              ],
              ['Inefficiency warnings', <span className="text-muted">none</span>],
            ]}
          />
          <p className="mt-2 text-[12px] text-muted">Values appear once the status line or OpenTelemetry (Phase 7) reports usage. Nothing is estimated here.</p>
        </Panel>

        <Panel
          title="Integration health"
          actions={
            <a className="text-[12px] text-accent underline" href={href('integrations')}>
              Details
            </a>
          }
        >
          <QueryView q={diag}>
            {(d) =>
              d.latest ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap gap-1.5">
                    {(['pass', 'warn', 'fail', 'skip'] as const).map((k) => (
                      <Badge key={k} tone={stateTone(k)}>
                        {diagCounts?.[k] ?? 0} {k}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-muted">Last checked {ago(d.latest.ranAt)}.</p>
                </div>
              ) : (
                <p className="text-muted">Not checked yet. Run diagnostics from Integrations or <Mono>tokenmind doctor</Mono>.</p>
              )
            }
          </QueryView>
        </Panel>

        <Panel
          title="Recent events"
          bodyClass="p-0"
          actions={
            <a className="text-[12px] text-accent underline" href={href('activity')}>
              All activity
            </a>
          }
        >
          <QueryView q={events}>
            {(d) => (d.events.length ? <EventList events={d.events} compact /> : <Empty title="No events yet">Run <Mono>tokenmind doctor</Mono> to check the plugin and hooks.</Empty>)}
          </QueryView>
        </Panel>
      </div>

      <NewConversationDialog open={newConv} onClose={() => setNewConv(false)} projectId={projectId} />
    </div>
  );
}

/** Context occupancy as measured by the status line. When unknown the bar stays empty and says why. */
function ContextBar({ prepare, handoff, context }: { prepare?: number; handoff?: number; context?: ContextStatus }) {
  const pct = context?.percent ?? null;
  const reason = context?.reason ?? 'No status line data for this session.';
  const tone = pct === null ? 'neutral' : handoff !== undefined && pct >= handoff ? 'err' : prepare !== undefined && pct >= prepare ? 'warn' : 'ok';
  const label = pct === null ? 'unknown' : `${pct}%${context?.state === 'stale' ? ' · stale' : ''}`;
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[12px]">
        <span className="text-[11px] tracking-wide text-muted uppercase">Context</span>
        <Badge tone={context?.state === 'stale' ? 'warn' : tone} title={reason}>
          {label}
        </Badge>
      </div>
      <div
        className="relative h-2 overflow-hidden rounded-sm bg-sunken"
        role="img"
        aria-label={`Context occupancy ${pct === null ? 'unknown' : `${pct}%`}. Prepare at ${prepare ?? '?'}%, hand off at ${handoff ?? '?'}%.`}
      >
        {pct !== null && <span className={cx('absolute inset-y-0 left-0', tone === 'err' ? 'bg-err' : tone === 'warn' ? 'bg-warn' : 'bg-accent', context?.state === 'stale' && 'opacity-50')} style={{ width: `${Math.min(100, pct)}%` }} />}
        {prepare !== undefined && <span className="absolute inset-y-0 w-px bg-warn" style={{ left: `${prepare}%` }} />}
        {handoff !== undefined && <span className="absolute inset-y-0 w-px bg-err" style={{ left: `${handoff}%` }} />}
      </div>
      <p className="mt-1 text-[12px] text-muted">
        {reason}
        {context?.sampledAt && pct !== null ? ` Updated ${ago(context.sampledAt)}${context.contextWindowSize ? ` · window ${context.contextWindowSize.toLocaleString()} tokens` : ''}.` : ''}
      </p>
    </div>
  );
}

function NewConversationDialog({ open, onClose, projectId }: { open: boolean; onClose: () => void; projectId: string | null }) {
  const [title, setTitle] = useState('');
  const create = useAction(actions.createConversation, [['conversations'], ['projects']]);
  return (
    <ConfirmDialog
      open={open}
      title="New logical conversation"
      confirmLabel="Create"
      busy={create.isPending}
      error={create.error}
      onCancel={() => {
        create.reset();
        onClose();
      }}
      onConfirm={() => {
        if (!projectId || !title.trim()) return;
        create.mutate(
          { projectId, title: title.trim() },
          {
            onSuccess: () => {
              setTitle('');
              onClose();
            },
          },
        );
      }}
    >
      <Field label="Title" hint="A conversation groups the physical Claude Code sessions that work on one task.">
        <input className={`${inputClass} w-full`} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus required />
      </Field>
    </ConfirmDialog>
  );
}
