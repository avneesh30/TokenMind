import { ChevronDown, ChevronRight, Copy, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fetchCheckpoint, useCheckpoints, useConversations, useEvents, useSessionDetail, useSessionLedger, useSessions, type LedgerAnswer } from '../api/hooks.ts';
import type { PhysicalSession } from '../api/types.ts';
import { EventList } from '../components/EventList.tsx';
import { Badge, Button, cx, Drawer, Empty, Fields, inputClass, Mono, PageHeader, Panel, QueryView, stateTone } from '../components/ui.tsx';
import { ago, dateTime, duration, shortId } from '../lib/format.ts';
import { useProject } from '../lib/project.tsx';

export function Sessions() {
  const { projectId, project } = useProject();
  const conversations = useConversations(projectId);
  const sessions = useSessions(projectId);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const groups = useMemo(() => {
    const byConv = new Map<string, PhysicalSession[]>();
    for (const s of sessions.data?.sessions ?? []) byConv.set(s.logicalConversationId, [...(byConv.get(s.logicalConversationId) ?? []), s]);
    const f = filter.trim().toLowerCase();
    return (conversations.data?.conversations ?? [])
      .map((c) => ({ c, sessions: (byConv.get(c.id) ?? []).sort((a, b) => a.sequence - b.sequence) }))
      .filter(({ c, sessions: ss }) => !f || c.title.toLowerCase().includes(f) || ss.some((s) => s.providerSessionId.includes(f) || s.id.includes(f) || (s.model ?? '').includes(f)));
  }, [conversations.data, sessions.data, filter]);

  if (!projectId) {
    return (
      <div className="p-4">
        <PageHeader title="Sessions" />
        <Panel>
          <Empty title="No project selected">Attach a project to see its sessions.</Empty>
        </Panel>
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 p-4">
        <PageHeader
          title="Sessions"
          description={
            <>
              Logical conversations in <span className="font-medium text-fg">{project?.displayName}</span>, each with the physical Claude Code sessions that worked on it.
            </>
          }
          actions={
            <label className="relative">
              <span className="sr-only">Search sessions</span>
              <Search size={13} className="absolute top-2 left-2 text-muted" aria-hidden />
              <input className={`${inputClass} w-56 pl-7`} placeholder="Search title, session id, model" value={filter} onChange={(e) => setFilter(e.target.value)} />
            </label>
          }
        />
        <Panel bodyClass="p-0">
          <QueryView q={conversations}>
            {() =>
              groups.length === 0 ? (
                <Empty title={filter ? 'No matches' : 'No sessions yet'}>{filter ? 'Try another search.' : 'Sessions appear on the first hook event from Claude Code in this project.'}</Empty>
              ) : (
                <ul className="divide-y divide-line">
                  {groups.map(({ c, sessions: ss }) => {
                    const isOpen = open[c.id] ?? true;
                    return (
                      <li key={c.id}>
                        <button type="button" aria-expanded={isOpen} onClick={() => setOpen((o) => ({ ...o, [c.id]: !isOpen }))} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-panel">
                          {isOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
                          <span className="font-medium">{c.title}</span>
                          <Badge tone={c.status === 'open' ? 'ok' : 'neutral'}>{c.status}</Badge>
                          <span className="ml-auto text-muted">
                            {ss.length} session{ss.length === 1 ? '' : 's'} · {ago(c.updatedAt)}
                          </span>
                        </button>
                        {isOpen && ss.length > 0 && (
                          <ul className="pb-1">
                            {ss.map((s) => (
                              <li key={s.id}>
                                <button
                                  type="button"
                                  onClick={() => setSelected(s.id)}
                                  aria-pressed={selected === s.id}
                                  className={cx('grid w-full grid-cols-[40px_90px_1fr_auto] items-center gap-2 py-1 pr-3 pl-9 text-left hover:bg-panel sm:grid-cols-[40px_90px_150px_1fr_auto]', selected === s.id && 'bg-accent-soft')}
                                >
                                  <span className="font-mono text-[12px] text-muted">#{s.sequence}</span>
                                  <Mono title={s.providerSessionId}>{shortId(s.id)}</Mono>
                                  <span className="hidden truncate sm:inline">{s.model ?? 'model unknown'}</span>
                                  <span className="truncate text-muted">
                                    {dateTime(s.startedAt)}
                                    {s.endedAt ? ` → ${dateTime(s.endedAt)}` : ''}
                                    {s.endReason ? ` · ${s.endReason}` : ''}
                                  </span>
                                  <Badge tone={stateTone(s.state)}>{s.state}</Badge>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {isOpen && ss.length === 0 && <p className="pb-2 pl-9 text-muted">No physical sessions yet.</p>}
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </QueryView>
        </Panel>
        <p className="mt-2 text-[12px] text-muted">
          Resuming (<Mono>claude --resume</Mono>) reloads the old context and its tokens. A TokenMind handoff (<Mono>/clear</Mono> after a checkpoint) starts a fresh context with only a bounded continuation packet.
        </p>
      </div>
      <SessionDrawer projectId={projectId} id={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

function SessionDrawer({ projectId, id, onClose }: { projectId: string; id: string | null; onClose: () => void }) {
  const q = useSessionDetail(projectId, id);
  const events = useEvents({ projectId, sessionId: id, limit: 50 });
  const ledger = useSessionLedger(projectId, id);
  const [copied, setCopied] = useState(false);
  const [copiedPacket, setCopiedPacket] = useState(false);
  const checkpoints = useCheckpoints(projectId);
  const latestCheckpoint = checkpoints.data?.checkpoints.find((c) => c.physicalSessionId === id && (c.status === 'pending' || c.status === 'claimed')) ?? null;
  return (
    <Drawer open={!!id} title={`Session ${shortId(id)}`} onClose={onClose}>
      <QueryView q={q}>
        {({ session: s, transitions }) => (
          <div className="space-y-4">
            <Fields
              rows={[
                ['State', <Badge tone={stateTone(s.state)}>{s.state}</Badge>],
                ['Claude session', <Mono>{s.providerSessionId}</Mono>],
                ['Provider', `${s.provider} · ${s.mode}`],
                ['Model', s.model ?? 'unknown'],
                ['Branch', s.branch ?? '—'],
                ['Started', `${dateTime(s.startedAt)} (${s.startSource ?? 'unknown'})`],
                ['Ended', s.endedAt ? `${dateTime(s.endedAt)} · ${s.endReason ?? ''}` : '—'],
                ['Duration', s.endedAt ? duration(Date.parse(s.endedAt) - Date.parse(s.startedAt)) : 'still running'],
                ['Events', String(s.eventCount)],
                ['Predecessor', s.parentSessionId ? <Mono>{shortId(s.parentSessionId)}</Mono> : 'none'],
              ]}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button
                icon={<Copy size={13} aria-hidden />}
                onClick={() => {
                  void navigator.clipboard.writeText(s.providerSessionId).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  });
                }}
              >
                {copied ? 'Copied' : 'Copy session id'}
              </Button>
              <Button
                icon={<Copy size={13} aria-hidden />}
                disabled={!latestCheckpoint}
                title={latestCheckpoint ? 'Copy the continuation packet of this session\'s latest checkpoint' : 'This session has no checkpoint'}
                onClick={() => {
                  if (!latestCheckpoint) return;
                  void fetchCheckpoint(projectId, latestCheckpoint.id)
                    .then((d) => (d.continuation ? navigator.clipboard.writeText(d.continuation.text) : Promise.reject(new Error(d.invalidReason ?? 'invalid'))))
                    .then(() => {
                      setCopiedPacket(true);
                      setTimeout(() => setCopiedPacket(false), 1500);
                    });
                }}
              >
                {copiedPacket ? 'Copied' : 'Copy continuation prompt'}
              </Button>
            </div>
            <section>
              <h3 className="mb-1 font-semibold">Handoff chain</h3>
              {transitions.length === 0 ? (
                <p className="text-muted">No state changes recorded.</p>
              ) : (
                <ol className="space-y-1">
                  {transitions.map((t, i) => (
                    <li key={i} className="text-[12px]">
                      <span className="text-muted">{dateTime(t.createdAt)}</span> {t.from} → <Badge tone={stateTone(t.to)}>{t.to}</Badge> <span className="text-muted">({t.event}{t.reason ? `: ${t.reason}` : ''})</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <LedgerSection answer={ledger.data} loading={ledger.isLoading} />
            <section>
              <h3 className="mb-1 font-semibold">Transcript</h3>
              <p className="text-muted">Not stored. TokenMind keeps only event metadata unless transcript indexing is turned on in Settings.</p>
            </section>
            <section>
              <h3 className="mb-1 font-semibold">Events</h3>
              {events.data?.events.length ? <EventList events={events.data.events} compact /> : <p className="text-muted">None.</p>}
            </section>
          </div>
        )}
      </QueryView>
    </Drawer>
  );
}

const tok = (n: number | null) => (n === null ? 'unknown' : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString('en-US'));

/** Tokens per request and what each compaction did to the work, as measured from the transcript. */
function LedgerSection({ answer, loading }: { answer: LedgerAnswer | undefined; loading: boolean }) {
  if (loading) return <section><h3 className="mb-1 font-semibold">Token ledger</h3><p className="text-muted">Reading the transcript…</p></section>;
  if (!answer) return null;
  if (answer.state === 'unknown') return <section><h3 className="mb-1 font-semibold">Token ledger</h3><p className="text-muted">Unknown: {answer.reason}</p></section>;
  const l = answer.ledger;
  const s = l.signals;
  return (
    <section>
      <h3 className="mb-1 font-semibold">Token ledger <span className="font-normal text-muted">(measured from the transcript, an undocumented source)</span></h3>
      <Fields
        rows={[
          ['Requests', `${l.requests.toLocaleString('en-US')} main · ${l.subagent.requests.toLocaleString('en-US')} subagent`],
          ['Cache read', tok(l.tokens.cacheRead)],
          ['Cache write', tok(l.tokens.cacheWrite)],
          ['Output', tok(l.tokens.output)],
          ['Context per request', `first ${tok(l.context.first)} · median ${tok(l.context.median)} · max ${tok(l.context.max)}`],
          ['Tool calls', `${s.toolCalls.toLocaleString('en-US')} · ${s.toolErrors} failed · ${s.reReads} re-read`],
          ['Corrections (estimated)', `${s.corrections} in ${s.prompts} prompts`],
          ['Cold starts after a break', l.coldStarts?.requests ? `${l.coldStarts.requests} · ${tok(l.coldStarts.tokensRewritten)} tokens written to the cache again` : 'none'],
          ['Shortened outputs', l.trimmed?.outputs ? `${l.trimmed.outputs} · ~${tok(Math.ceil(l.trimmed.charsLeftOut / 4))} tokens left out (estimated)` : 'none'],
        ]}
      />
      {l.boundaries.length ? (
        <ol className="mt-2 space-y-1 text-[12px]">
          {l.boundaries.map((b, i) => (
            <li key={i}>
              <span className="text-muted">{b.at ? dateTime(b.at) : 'unknown'}</span> compaction ({b.trigger ?? 'unknown'}): {tok(b.contextBefore)} → {tok(b.contextAfter)} · after it {b.reReadsOfEarlierFiles} earlier file(s) read again, {b.after.toolErrors}/{b.after.toolCalls} tools failed (before {b.before.toolErrors}/{b.before.toolCalls})
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-1 text-[12px] text-muted">No compaction in this session.</p>
      )}
      <ul className="mt-2 space-y-0.5 text-[12px] text-muted">
        {answer.notes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
    </section>
  );
}
