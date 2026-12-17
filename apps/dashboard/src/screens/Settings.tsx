import { Download, RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { downloadJson, qs } from '../api/client.ts';
import { actions, useAction, useSettings, useStatus } from '../api/hooks.ts';
import type { Settings as SettingsT } from '../api/types.ts';
import { Button, ConfirmDialog, cx, Field, InlineError, inputClass, Mono, PageHeader, Panel, QueryView } from '../components/ui.tsx';
import { href } from '../lib/router.ts';
import { useProject } from '../lib/project.tsx';

type Scope = 'global' | 'project';

export function Settings() {
  const { projectId, project } = useProject();
  // Until the user picks a tab, follow the selected project (it may still be loading on first render).
  const [chosenScope, setScope] = useState<Scope | null>(null);
  const scope: Scope = chosenScope ?? (projectId ? 'project' : 'global');
  const pid = scope === 'project' ? projectId : null;
  const q = useSettings(pid);
  // Kept here because the form remounts with fresh values after every confirmed save.
  const [saved, setSaved] = useState(false);

  return (
    <div className="p-4">
      <PageHeader
        title="Settings"
        description="Project settings override global ones. Every change is validated by the daemon before it is saved."
        actions={
          <div role="tablist" aria-label="Settings scope" className="flex rounded-tm border border-line">
            {(['global', 'project'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={scope === s}
                disabled={s === 'project' && !projectId}
                onClick={() => {
                  setScope(s);
                  setSaved(false);
                }}
                className={cx('h-7 px-2.5 first:rounded-l-tm last:rounded-r-tm disabled:opacity-50', scope === s ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-sunken')}
              >
                {s === 'global' ? 'Global' : `Project: ${project?.displayName ?? '—'}`}
              </button>
            ))}
          </div>
        }
      />
      <QueryView q={q}>{(d) => <SettingsForm key={`${scope}:${pid}:${JSON.stringify(d.effective)}`} effective={d.effective} overrides={scope === 'project' ? d.projectPatch : d.globalPatch} projectId={pid} saved={saved} setSaved={setSaved} />}</QueryView>
    </div>
  );
}

const SHIELD_KINDS = [
  ['secret', 'Secrets', 'API keys, tokens, passwords, private keys, connection strings'],
  ['pii', 'Personal (PII)', 'Aadhaar, PAN, passport, email, phone, date of birth, SSN'],
  ['pfi', 'Financial (PFI)', 'Card numbers, CVV, IBAN, IFSC, UPI, bank accounts, GSTIN'],
  ['phi', 'Health (PHI)', 'ABHA, patient and record numbers, insurance ids, NHS, ICD-10'],
] as const;

function patternsText(list: ReadonlyArray<{ name: string; pattern: string }>): string {
  return list.map((p) => `${p.name} = ${p.pattern}`).join('\n');
}

/** `name = regex` lines; an invalid line is reported, never saved. */
function parsePatterns(text: string): { patterns: Array<{ name: string; pattern: string }>; error: string | null } {
  const patterns: Array<{ name: string; pattern: string }> = [];
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    const name = eq > 0 ? line.slice(0, eq).trim() : '';
    const pattern = eq > 0 ? line.slice(eq + 1).trim() : '';
    if (!name || !pattern || name.length > 40 || pattern.length > 500) return { patterns, error: `Line ${i + 1}: write it as name = regular expression` };
    try {
      new RegExp(pattern);
    } catch {
      return { patterns, error: `Line ${i + 1}: not a valid regular expression` };
    }
    patterns.push({ name, pattern });
  }
  return patterns.length > 50 ? { patterns, error: 'At most 50 patterns' } : { patterns, error: null };
}

function num(v: string): number {
  return v === '' ? NaN : Number(v);
}

/** Smallest patch that turns `base` into `next`. */
function diff(base: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(next)) {
    const b = base[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && b && typeof b === 'object' && !Array.isArray(b)) {
      const d = diff(b as Record<string, unknown>, v as Record<string, unknown>);
      if (Object.keys(d).length) out[k] = d;
    } else if (JSON.stringify(v) !== JSON.stringify(b)) {
      out[k] = v;
    }
  }
  return out;
}

function SettingsForm({ effective, overrides, projectId, saved, setSaved }: { effective: SettingsT; overrides: Partial<SettingsT> | null; projectId: string | null; saved: boolean; setSaved: (v: boolean) => void }) {
  const [s, setS] = useState<SettingsT>(effective);
  const [exclusions, setExclusions] = useState(effective.exclusions.join('\n'));
  const [patterns, setPatterns] = useState(patternsText(effective.shield.customPatterns));
  const [confirmReset, setConfirmReset] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const save = useAction(actions.patchSettings, [['settings']]);
  const reset = useAction(actions.resetSettings, [['settings']]);
  const status = useStatus();

  const parsedPatterns = useMemo(() => parsePatterns(patterns), [patterns]);
  const next: SettingsT = useMemo(
    () => ({ ...s, exclusions: exclusions.split('\n').map((x) => x.trim()).filter(Boolean), shield: { ...s.shield, customPatterns: parsedPatterns.patterns } }),
    [s, exclusions, parsedPatterns],
  );
  const patch = useMemo(() => diff(effective as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>), [effective, next]);
  const dirty = Object.keys(patch).length > 0;

  const errors: Record<string, string | null> = {
    prepare: !Number.isInteger(s.prepareThreshold) || s.prepareThreshold < 1 || s.prepareThreshold > 99 ? 'Whole number from 1 to 99' : s.prepareThreshold >= s.handoffThreshold ? 'Must be lower than the handoff threshold' : null,
    handoff: !Number.isInteger(s.handoffThreshold) || s.handoffThreshold < 2 || s.handoffThreshold > 100 ? 'Whole number from 2 to 100' : null,
    patterns: parsedPatterns.error,
  };
  const invalid = Object.values(errors).some(Boolean);
  const set = <K extends keyof SettingsT>(k: K, v: SettingsT[K]) => setS((p) => ({ ...p, [k]: v }));
  const setBudget = (k: keyof SettingsT['budgets'], v: number | boolean) => setS((p) => ({ ...p, budgets: { ...p.budgets, [k]: v } }));
  const setShield = (patch: Partial<SettingsT['shield']>) => setS((p) => ({ ...p, shield: { ...p.shield, ...patch } }));
  const setOutput = (patch: Partial<SettingsT['toolOutput']>) => setS((p) => ({ ...p, toolOutput: { ...p.toolOutput, ...patch } }));
  const numInput = (value: number, onChange: (n: number) => void, extra: { min?: number; max?: number } = {}) => (
    <input type="number" inputMode="numeric" className={`${inputClass} w-28`} value={Number.isNaN(value) ? '' : value} min={extra.min} max={extra.max} onChange={(e) => onChange(num(e.target.value))} />
  );
  const overridden = overrides ? Object.keys(overrides) : [];

  return (
    <>
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && dirty) save.mutate({ projectId, patch }, { onSuccess: () => setSaved(true) });
      }}
    >
      {projectId && (
        <p className="text-muted">
          {overridden.length ? (
            <>
              This project overrides: <Mono>{overridden.join(', ')}</Mono>. Everything else is inherited from global settings.
            </>
          ) : (
            'This project inherits every setting from the global settings. Changes here apply to this project only.'
          )}
        </p>
      )}

      <Panel title="Session handoff">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex items-start gap-2 sm:col-span-2 lg:col-span-3">
            <input type="checkbox" className="mt-0.5" checked={s.autoHandoff} onChange={(e) => set('autoHandoff', e.target.checked)} />
            <span>
              <span className="font-medium">Automatic handoff</span>
              <span className="block text-[12px] text-muted">Off by default. In native mode TokenMind saves the checkpoint and asks you to run /clear; it never switches sessions itself. Automatic handoff stays locked until the validation gates pass.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 sm:col-span-2 lg:col-span-3">
            <input type="checkbox" className="mt-0.5" checked={s.autoCompact} onChange={(e) => set('autoCompact', e.target.checked)} />
            <span>
              <span className="font-medium">Auto compact at the handoff threshold</span>
              <span className="block text-[12px] text-muted">
                Off by default. When context reaches the handoff threshold, TokenMind compacts the conversation itself when the turn ends (the same as running /compact), then gives the session its task back. Nothing to click. Compaction is Claude Code's own and uses model tokens, as its automatic compaction does. Needs the TokenMind plugin 0.3.4 or newer.
              </span>
            </span>
          </label>
          <Field label="Prepare threshold (%)" hint="Save a checkpoint at this context level." error={errors.prepare}>
            {numInput(s.prepareThreshold, (n) => set('prepareThreshold', n), { min: 1, max: 99 })}
          </Field>
          <Field label="Handoff threshold (%)" hint="Suggest or start the handoff here." error={errors.handoff}>
            {numInput(s.handoffThreshold, (n) => set('handoffThreshold', n), { min: 2, max: 100 })}
          </Field>
          <Field label="Hysteresis (%)" hint="Must drop this far below a threshold before it can fire again.">
            {numInput(s.hysteresisPercent, (n) => set('hysteresisPercent', n), { min: 0, max: 30 })}
          </Field>
          <Field label="Cooldown (minutes)">{numInput(s.cooldownMinutes, (n) => set('cooldownMinutes', n), { min: 0 })}</Field>
          <Field label="Prompts between rotations">{numInput(s.minPromptsBetweenRotations, (n) => set('minPromptsBetweenRotations', n), { min: 0 })}</Field>
          <Field label="Rotation limit per task">{numInput(s.maxRotationsPerTask, (n) => set('maxRotationsPerTask', n), { min: 0, max: 100 })}</Field>
        </div>
      </Panel>

      <Panel title="Long command output">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex items-start gap-2 sm:col-span-2 lg:col-span-3">
            <input type="checkbox" className="mt-0.5" checked={s.toolOutput.enabled} onChange={(e) => setOutput({ enabled: e.target.checked })} />
            <span>
              <span className="font-medium">Shorten long command output</span>
              <span className="block text-[12px] text-muted">
                Off by default. Command output stays in the conversation and is sent again with every later request. Above the threshold, Claude reads the first and last lines and a note naming a file that holds all of it, which it can read when the middle matters. Failed commands are never shortened. Claude Code itself does this only above about 30,000 characters. Needs the TokenMind plugin 0.4.4 or newer; `tokenmind ledger` counts what it left out.
              </span>
            </span>
          </label>
          <Field label="Shorten above (characters)">{numInput(s.toolOutput.thresholdChars, (n) => setOutput({ thresholdChars: n }), { min: 2000, max: 30000 })}</Field>
          <Field label="Keep from the start">{numInput(s.toolOutput.headChars, (n) => setOutput({ headChars: n }), { min: 200, max: 10000 })}</Field>
          <Field label="Keep from the end">{numInput(s.toolOutput.tailChars, (n) => setOutput({ tailChars: n }), { min: 200, max: 10000 })}</Field>
        </div>
      </Panel>

      <Panel title="Token budgets (what TokenMind may add to the model's context)">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Startup memory">{numInput(s.budgets.startupMemoryTokens, (n) => setBudget('startupMemoryTokens', n), { min: 0 })}</Field>
          <Field label="Continuation packet">{numInput(s.budgets.continuationPacketTokens, (n) => setBudget('continuationPacketTokens', n), { min: 0 })}</Field>
          <Field label="Checkpoint summary">{numInput(s.budgets.checkpointSummaryTokens, (n) => setBudget('checkpointSummaryTokens', n), { min: 0 })}</Field>
          <Field label="Per-session cap">{numInput(s.budgets.sessionInjectionCapTokens, (n) => setBudget('sessionInjectionCapTokens', n), { min: 0 })}</Field>
          <label className="flex items-start gap-2 self-end">
            <input type="checkbox" className="mt-0.5" checked={s.budgets.perPromptInjectionEnabled} onChange={(e) => setBudget('perPromptInjectionEnabled', e.target.checked)} />
            <span>
              <span className="font-medium">Per-prompt injection</span>
              <span className="block text-[12px] text-muted">Off by default: adds tokens to every prompt.</span>
            </span>
          </label>
          <Field label="Per-prompt budget">{numInput(s.budgets.perPromptInjectionTokens, (n) => setBudget('perPromptInjectionTokens', n), { min: 0 })}</Field>
        </div>
      </Panel>

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Memory and privacy">
          <div className="space-y-3">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={s.memory.startupInjection}
                onChange={(e) => setS((p) => ({ ...p, memory: { ...p.memory, startupInjection: e.target.checked } }))}
              />
              <span>
                <span className="font-medium">Startup memory</span>
                <span className="block text-[12px] text-muted">
                  At a fresh start or resume, give the session the most relevant stored memory, within the startup budget. The continuation after <code>/clear</code> is separate.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={s.memory.compactionRestore}
                onChange={(e) => setS((p) => ({ ...p, memory: { ...p.memory, compactionRestore: e.target.checked } }))}
              />
              <span>
                <span className="font-medium">Task restore after compaction</span>
                <span className="block text-[12px] text-muted">
                  When Claude Code compacts (on its own or with <code>/compact</code>), give the session its task back: objective, pending steps, changed files, test results and pinned memory, within the continuation budget. Nothing to click.
                </span>
              </span>
            </label>
            <Field label="Retention (days)">{numInput(s.memory.retentionDays, (n) => setS((p) => ({ ...p, memory: { ...p.memory, retentionDays: n } })), { min: 1, max: 3650 })}</Field>
            <Field label="Exclusions" hint="One glob per line. Matching files are never read into memory.">
              <textarea className={`${inputClass} w-full h-28 py-1 font-mono text-[12px]`} value={exclusions} onChange={(e) => setExclusions(e.target.value)} />
            </Field>
            <p className="text-[12px] text-muted">
              Transcript and attachment indexing are set per project on the{' '}
              <a className="text-accent underline" href={href('memory')}>
                Memory
              </a>{' '}
              screen. Embeddings and summarization are not implemented; TokenMind does not call a model to summarize.
            </p>
          </div>
        </Panel>
        <Panel title="Routing and storage">
          <div className="space-y-2">
            <p>
              Routing strategy: <span className="font-medium">{s.routing.strategy}</span> ·{' '}
              <a className="text-accent underline" href={href('models')}>
                edit on Models
              </a>
            </p>
            <p>
              Data folder: <Mono>{status.data?.dataDir ?? 'unknown'}</Mono>
            </p>
            <p className="text-[12px] text-muted">Starting a fresh session does not reset your Claude plan or rate limits. It only shrinks the context each message carries.</p>
            <p className="text-[12px] text-muted">
              Theme is set from the toolbar and stored in this browser. To delete a project's data, use{' '}
              <a className="text-accent underline" href={href('projects')}>
                Projects
              </a>
              ; to check health, use{' '}
              <a className="text-accent underline" href={href('integrations')}>
                Integrations
              </a>
              .
            </p>
          </div>
        </Panel>
      </div>

      <Panel title="Secret Shield">
        <div className="space-y-3">
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={s.shield.enabled} onChange={(e) => setShield({ enabled: e.target.checked })} />
            <span>
              <span className="font-medium">Hide secrets and personal data from the model</span>
              <span className="block text-[12px] text-muted">
                Keys, passwords and personal, financial or health data in your prompts, attached files and tool output reach the model as a placeholder such as{' '}
                <Mono>⟦secret:openai_key#3⟧</Mono>. The values are kept encrypted on this computer. A command uses one with <Mono>$(tokenmind secret get openai_key#3)</Mono>,
                so the value never appears in the command. Found by local rules, never by a model; text that matches no rule is not caught. Needs the TokenMind plugin 0.4.0 or newer.
              </span>
            </span>
          </label>
          <div className="flex flex-wrap gap-x-5 gap-y-1.5">
            {SHIELD_KINDS.map(([key, label, hint]) => (
              <label key={key} className="flex items-start gap-2" title={hint}>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  disabled={!s.shield.enabled}
                  checked={s.shield.categories[key]}
                  onChange={(e) => setShield({ categories: { ...s.shield.categories, [key]: e.target.checked } })}
                />
                <span>
                  <span className="font-medium">{label}</span>
                  <span className="block text-[12px] text-muted">{hint}</span>
                </span>
              </label>
            ))}
          </div>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" disabled={!s.shield.enabled} checked={s.shield.pastedRules} onChange={(e) => setShield({ pastedRules: e.target.checked })} />
            <span>
              <span className="font-medium">Look harder at what you type or paste</span>
              <span className="block text-[12px] text-muted">
                In prompts and attached text only: a password with no label (random-looking letters, digits and symbols), and credential blocks such as "Username - … / Password - … / Server IP - …", whose user name and password are hidden whatever they look like. Tool output, mostly code, does not get these rules. Needs plugin 0.4.1 or newer.
              </span>
            </span>
          </label>
          <Field label="When a check fails">
            <select className={`${inputClass} w-64`} value={s.shield.onError} disabled={!s.shield.enabled} onChange={(e) => setShield({ onError: e.target.value as SettingsT['shield']['onError'] })}>
              <option value="block">Block the prompt (nothing unchecked is sent)</option>
              <option value="allow">Send it unchecked</option>
            </select>
          </Field>
          <Field label="Your own patterns" hint="One per line: name = regular expression. Each match is hidden as a secret, e.g. employee_id = EMP-\d{5}" error={errors.patterns}>
            <textarea className={`${inputClass} w-full h-20 py-1 font-mono text-[12px]`} value={patterns} disabled={!s.shield.enabled} onChange={(e) => setPatterns(e.target.value)} />
          </Field>
          <p className="text-[12px] text-muted">
            See what is hidden with <Mono>tokenmind secret list</Mono> (never the values). Show one on your own terminal with <Mono>tokenmind secret reveal 3</Mono>; delete with <Mono>tokenmind secret forget 3</Mono>.
          </p>
        </div>
      </Panel>

      <InlineError error={save.error ?? reset.error ?? exportError} />
      <div className="sticky bottom-0 flex flex-wrap items-center gap-1.5 border-t border-line bg-app py-2">
        <Button type="submit" variant="primary" busy={save.isPending} disabled={!dirty || invalid}>
          Save changes
        </Button>
        <Button
          onClick={() => {
            setS(effective);
            setExclusions(effective.exclusions.join('\n'));
            setPatterns(patternsText(effective.shield.customPatterns));
          }}
          disabled={!dirty}
        >
          Discard
        </Button>
        <span aria-live="polite" className="text-[12px] text-muted">
          {dirty ? 'Unsaved changes' : saved ? 'Saved.' : ''}
        </span>
        <span className="ml-auto flex gap-1.5">
          <Button
            icon={<Download size={13} aria-hidden />}
            onClick={() => {
              setExportError(null);
              downloadJson(`/api/v1/settings${qs({ projectId })}`, `tokenmind-settings${projectId ? '-project' : ''}.json`).catch(setExportError);
            }}
          >
            Export
          </Button>
          <Button icon={<RotateCcw size={13} aria-hidden />} onClick={() => setConfirmReset(true)}>
            {projectId ? 'Reset to global' : 'Reset to defaults'}
          </Button>
        </span>
      </div>
    </form>
    <ConfirmDialog
      open={confirmReset}
      title={projectId ? 'Remove all project overrides?' : 'Reset global settings to defaults?'}
      confirmLabel="Reset"
      busy={reset.isPending}
      error={reset.error}
      onCancel={() => setConfirmReset(false)}
      onConfirm={() =>
        reset.mutate(
          { projectId },
          {
            onSuccess: () => {
              setConfirmReset(false);
              setSaved(false);
            },
          },
        )
      }
    >
      <p>{projectId ? 'This project will use the global settings again.' : 'Global settings return to the built-in defaults (prepare 70%, handoff 80%). Project overrides are kept.'}</p>
    </ConfirmDialog>
    </>
  );
}
