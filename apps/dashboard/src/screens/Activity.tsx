import { useMemo, useState } from 'react';
import { useEvents } from '../api/hooks.ts';
import type { StoredEvent } from '../api/types.ts';
import { EventList, isAuditEvent, isErrorEvent, latency } from '../components/EventList.tsx';
import { Badge, cx, Drawer, Empty, Fields, inputClass, Mono, PageHeader, Panel, QueryView } from '../components/ui.tsx';
import { dateTime, eventSummary } from '../lib/format.ts';
import { useLive } from '../lib/live.tsx';
import { useProject } from '../lib/project.tsx';

type Tab = 'activity' | 'errors' | 'audit';

export function Activity() {
  const { projectId, project } = useProject();
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const [tab, setTab] = useState<Tab>('activity');
  const [hook, setHook] = useState('');
  const [session, setSession] = useState('');
  const [selected, setSelected] = useState<StoredEvent | null>(null);
  const live = useLive();
  const q = useEvents({ projectId: scope === 'project' ? projectId : null, limit: 500 });

  const events = useMemo(() => q.data?.events ?? [], [q.data]);
  const hooks = useMemo(() => [...new Set(events.map((e) => e.hookEventName).filter(Boolean))].sort() as string[], [events]);
  const sessions = useMemo(() => [...new Set(events.map((e) => e.sessionId).filter(Boolean))] as string[], [events]);
  const filtered = events.filter((e) => (tab === 'errors' ? isErrorEvent(e) : tab === 'audit' ? isAuditEvent(e) : true) && (!hook || e.hookEventName === hook) && (!session || e.sessionId === session));
  const counts = { activity: events.length, errors: events.filter(isErrorEvent).length, audit: events.filter(isAuditEvent).length };

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 p-4">
        <PageHeader
          title="Activity"
          description={
            <>
              Every hook event TokenMind received, newest first. Updates live ({live.state}). Recording events uses no model tokens.
            </>
          }
        />
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label="Event type" className="flex rounded-tm border border-line">
            {(['activity', 'errors', 'audit'] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx('h-7 px-2.5 capitalize first:rounded-l-tm last:rounded-r-tm', tab === t ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-sunken')}>
                {t} <span className="text-muted">{counts[t]}</span>
              </button>
            ))}
          </div>
          <select aria-label="Scope" className={`${inputClass} w-auto`} value={scope} onChange={(e) => setScope(e.target.value as 'project' | 'all')}>
            <option value="project">{project ? project.displayName : 'Current project'}</option>
            <option value="all">All projects</option>
          </select>
          <select aria-label="Hook" className={`${inputClass} w-auto`} value={hook} onChange={(e) => setHook(e.target.value)}>
            <option value="">All hooks</option>
            {hooks.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
          <select aria-label="Session" className={`${inputClass} w-auto max-w-[200px]`} value={session} onChange={(e) => setSession(e.target.value)}>
            <option value="">All sessions</option>
            {sessions.map((s) => (
              <option key={s} value={s}>
                {s.slice(0, 16)}
              </option>
            ))}
          </select>
        </div>
        <Panel bodyClass="p-0">
          <div className="hidden items-center gap-2 border-b border-line px-2 py-1 text-[11px] tracking-wide text-muted uppercase sm:flex">
            <span className="w-[70px]">Time</span>
            <span className="w-[130px]">Event</span>
            <span className="flex-1">Summary</span>
            <span className="w-[80px] text-right">Session</span>
            <span className="hidden w-[60px] text-right md:inline">Latency</span>
          </div>
          <QueryView q={q}>
            {() =>
              filtered.length === 0 ? (
                <Empty title={events.length === 0 ? 'No events have arrived' : 'Nothing matches these filters'}>
                  {events.length === 0 ? (
                    <>
                      Run <Mono>tokenmind doctor</Mono> to check that the plugin and hooks are installed.
                    </>
                  ) : (
                    'Clear a filter to see more.'
                  )}
                </Empty>
              ) : (
                <EventList events={filtered} onSelect={setSelected} selectedId={selected?.id} />
              )
            }
          </QueryView>
        </Panel>
      </div>
      <Drawer open={!!selected} title={selected ? (selected.hookEventName ?? selected.type) : 'Event'} onClose={() => setSelected(null)}>
        {selected && (
          <div className="space-y-3">
            <p>{eventSummary(selected)}</p>
            <Fields
              rows={[
                ['Event id', <Mono>{selected.id}</Mono>],
                ['Sequence', String(selected.seq)],
                ['Type', selected.type],
                ['Occurred', dateTime(selected.occurredAt)],
                ['Received', dateTime(selected.receivedAt)],
                ['Session', selected.sessionId ? <Mono>{selected.sessionId}</Mono> : '—'],
                ['Claude Code', selected.claudeCodeVersion ?? 'unknown'],
                ['Handler latency', selected.handlerLatencyMs === null ? 'not reported' : latency(selected.handlerLatencyMs)],
                ['Tokens injected', selected.injectedTokensEstimate === null ? '0' : <>~{selected.injectedTokensEstimate} <Badge tone="warn">estimated</Badge></>],
              ]}
            />
            <section>
              <h3 className="mb-1 font-semibold">Stored payload</h3>
              <p className="mb-1 text-[12px] text-muted">Redacted and stripped of content before storage.</p>
              <pre className="tm-scroll max-h-[50vh] overflow-auto rounded-tm bg-sunken p-2 font-mono text-[11px]">{JSON.stringify(selected.payload, null, 2)}</pre>
            </section>
          </div>
        )}
      </Drawer>
    </div>
  );
}
