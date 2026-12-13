import { AlertTriangle, X } from 'lucide-react';
import { useState } from 'react';
import { actions, useAction, useModels, useSettings } from '../api/hooks.ts';
import type { Settings } from '../api/types.ts';
import { Badge, Button, cellClass, Empty, Field, Fields, InlineError, inputClass, PageHeader, Panel, QueryView, rowClass, Table } from '../components/ui.tsx';
import { label } from '../lib/format.ts';
import { useProject } from '../lib/project.tsx';

const STRATEGIES: Array<{ id: Settings['routing']['strategy']; text: string }> = [
  { id: 'manual', text: 'TokenMind suggests only; you choose (native default).' },
  { id: 'balanced', text: 'Light for allowlisted tasks, standard by default, strong for high-risk or complex work.' },
  { id: 'economy', text: 'Prefer lighter tiers where rules allow; never overrides the never-downgrade list.' },
  { id: 'quality', text: 'Prefer standard and strong; light only for documentation and formatting.' },
];
const TIERS = ['light', 'standard', 'strong'] as const;

export function Models() {
  const { projectId, project } = useProject();
  const models = useModels();
  const settings = useSettings(projectId);
  const save = useAction(actions.patchSettings, [['settings']]);
  const routing = settings.data?.effective.routing;

  return (
    <div className="space-y-3 p-4">
      <PageHeader
        title="Models"
        description={
          <>
            In native mode every routing choice is a <Badge tone="accent">suggestion</Badge>: Claude Code keeps the model you picked. Automatic routing exists only in managed mode (Phase 6). No model is ever called to choose a model.
          </>
        }
      />

      <Panel title="Model registry" bodyClass="p-0">
        <QueryView q={models}>
          {(d) =>
            d.models.length === 0 ? (
              <Empty title="Registry empty">{d.source}</Empty>
            ) : (
              <Table label="Models" head={['Model', 'Tier', 'Context limit', 'Available', 'Source']}>
                {d.models.map((m) => (
                  <tr key={m.id} className={rowClass}>
                    <td className={cellClass}>
                      {m.displayName} <span className="font-mono text-[12px] text-muted">{m.id}</span>
                    </td>
                    <td className={cellClass}>
                      <Badge>{m.tier}</Badge>
                    </td>
                    <td className={`${cellClass} font-mono text-[12px]`}>{m.contextLimit?.toLocaleString() ?? 'unknown'}</td>
                    <td className={cellClass}>{m.available ? <Badge tone="ok">yes</Badge> : <Badge tone="warn">no</Badge>}</td>
                    <td className={`${cellClass} text-muted`}>{m.source}</td>
                  </tr>
                ))}
              </Table>
            )
          }
        </QueryView>
      </Panel>

      {routing && projectId && (
        <Panel title={`Routing policy · ${project?.displayName}`}>
          <div className="grid gap-4 lg:grid-cols-2">
            <fieldset>
              <legend className="mb-1 font-medium">Strategy</legend>
              <div className="space-y-1">
                {STRATEGIES.map((s) => (
                  <label key={s.id} className="flex items-start gap-2">
                    <input type="radio" name="strategy" className="mt-0.5" checked={routing.strategy === s.id} disabled={save.isPending} onChange={() => save.mutate({ projectId, patch: { routing: { strategy: s.id } } })} />
                    <span>
                      <span className="font-medium">{label(s.id === 'quality' ? 'quality_first' : s.id)}</span> <span className="text-muted">{s.text}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="space-y-3">
              <Fields
                rows={[
                  ['Mid-session switch', `only below ${routing.midSessionSwitchMaxPercent}% context and ${routing.midSessionSwitchMaxTokens.toLocaleString()} tokens`],
                  ['Escalation limit', `${routing.maxEscalationsPerTask} tier step per task, only after a failed test, typecheck, lint or build`],
                ]}
              />
              <div>
                <div className="mb-1 font-medium">Agent tiers</div>
                <div className="grid grid-cols-[110px_1fr] items-center gap-1.5">
                  {(['tm-light', 'tm-standard', 'tm-strong'] as const).map((a) => (
                    <label key={a} className="contents">
                      <span className="font-mono text-[12px]">{a}</span>
                      <select className={`${inputClass} w-40`} value={routing.agentTiers[a]} disabled={save.isPending} onChange={(e) => save.mutate({ projectId, patch: { routing: { agentTiers: { ...routing.agentTiers, [a]: e.target.value } } } })}>
                        {TIERS.map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-[12px] text-muted">The plugin ships tm-light (Haiku), tm-standard (Sonnet) and tm-strong (Opus); this table records your preferred mapping.</p>
              </div>
            </div>
          </div>
          <NeverDowngrade projectId={projectId} list={routing.neverDowngrade} />
          <InlineError error={save.error} />
        </Panel>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Recent routing decisions">
          <Empty title="Nothing recorded">Decisions are recorded with their rule, inputs, chosen tier and outcome once the routing engine runs (Phase 4 suggestions).</Empty>
        </Panel>
        <Panel title="Usage by model">
          <Empty title="No measured usage">Per-model tokens come from telemetry only (status line or OpenTelemetry). No sample numbers are shown.</Empty>
        </Panel>
      </div>
    </div>
  );
}

function NeverDowngrade({ projectId, list }: { projectId: string; list: string[] }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [adding, setAdding] = useState('');
  const save = useAction(actions.patchSettings, [['settings']]);
  const current = draft ?? list;
  const removed = list.filter((x) => !current.includes(x));
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(list);

  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="mb-1 font-medium">Never route to the light tier</div>
      <div className="flex flex-wrap gap-1">
        {current.map((x) => (
          <span key={x} className="inline-flex h-6 items-center gap-1 rounded border border-line bg-panel pr-1 pl-2">
            {x}
            <button type="button" aria-label={`Remove ${x}`} className="rounded p-0.5 text-muted hover:text-err" onClick={() => setDraft(current.filter((y) => y !== x))}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      <form
        className="mt-2 flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const v = adding.trim().toLowerCase();
          if (v && !current.includes(v)) setDraft([...current, v]);
          setAdding('');
        }}
      >
        <Field label="Add category">
          <input className={`${inputClass} w-56`} value={adding} onChange={(e) => setAdding(e.target.value)} maxLength={60} />
        </Field>
        <Button type="submit" className="self-end">
          Add
        </Button>
      </form>
      {removed.length > 0 && (
        <p role="alert" className="mt-2 flex items-start gap-1.5 rounded-tm border border-warn bg-warn-soft px-2 py-1.5 text-warn">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
          Removing {removed.join(', ')} allows that work to be suggested for the light tier. Only do this if you are sure lighter models handle it safely.
        </p>
      )}
      {dirty && (
        <div className="mt-2 flex gap-1.5">
          <Button variant="primary" busy={save.isPending} onClick={() => save.mutate({ projectId, patch: { routing: { neverDowngrade: current } } }, { onSuccess: () => setDraft(null) })}>
            Save list
          </Button>
          <Button onClick={() => setDraft(null)}>Discard</Button>
        </div>
      )}
      <InlineError error={save.error} />
    </div>
  );
}
