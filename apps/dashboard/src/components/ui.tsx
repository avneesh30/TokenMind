import { AlertTriangle, CircleSlash, Loader2, Lock, RefreshCw, WifiOff, X } from 'lucide-react';
import { cloneElement, isValidElement, useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { ApiError } from '../api/client.ts';

const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');
export { cx };

type Variant = 'default' | 'primary' | 'danger' | 'ghost';
const VARIANTS: Record<Variant, string> = {
  default: 'border-line bg-panel hover:bg-sunken text-fg',
  primary: 'border-accent bg-accent text-white hover:opacity-90',
  danger: 'border-err text-err bg-transparent hover:bg-err-soft',
  ghost: 'border-transparent bg-transparent hover:bg-sunken text-fg',
};

export function Button({ variant = 'default', busy, icon, children, className, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean; icon?: ReactNode }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx('inline-flex h-7 items-center gap-1.5 rounded-tm border px-2.5 text-[13px] font-medium whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50', VARIANTS[variant], className)}
    >
      {busy ? <Loader2 size={14} className="animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
const TONES: Record<Tone, string> = {
  neutral: 'bg-sunken text-muted border-line',
  accent: 'bg-accent-soft text-accent border-transparent',
  ok: 'bg-ok-soft text-ok border-transparent',
  warn: 'bg-warn-soft text-warn border-transparent',
  err: 'bg-err-soft text-err border-transparent',
};

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={cx('inline-flex h-5 items-center rounded border px-1.5 text-[11px] font-medium whitespace-nowrap', TONES[tone])}>
      {children}
    </span>
  );
}

export function stateTone(state: string): Tone {
  if (['ACTIVE', 'CONTINUATION_CONFIRMED', 'RESTORE_CONFIRMED', 'pass', 'attached', 'active', 'measured', 'completed', 'claimed'].includes(state)) return 'ok';
  if (['FAILED', 'fail', 'error'].includes(state)) return 'err';
  if (['PREPARING_HANDOFF', 'HANDOFF_REQUESTED', 'HANDOFF_IN_PROGRESS', 'WAITING_FOR_SAFE_BOUNDARY', 'PAUSED', 'warn', 'blocked', 'invalidated', 'estimated', 'stale'].includes(state)) return 'warn';
  if (['CHECKPOINT_READY', 'SUCCESSOR_STARTED', 'in_progress'].includes(state)) return 'accent';
  return 'neutral';
}

export function Panel({ title, actions, children, className, bodyClass }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <section className={cx('min-w-0 rounded-tm border border-line bg-app', className)}>
      {(title || actions) && (
        <header className="flex min-h-9 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
          {title && <h2 className="text-[13px] font-semibold">{title}</h2>}
          {actions && <div className="flex items-center gap-1.5">{actions}</div>}
        </header>
      )}
      <div className={cx('p-3', bodyClass)}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h1 className="text-[15px] font-semibold">{title}</h1>
        {description && <p className="mt-0.5 text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] tracking-wide text-muted uppercase">{label}</div>
      <div className={cx('truncate text-[14px] font-semibold', tone === 'warn' && 'text-warn', tone === 'err' && 'text-err', tone === 'ok' && 'text-ok')}>{value}</div>
      {hint && <div className="truncate text-[12px] text-muted">{hint}</div>}
    </div>
  );
}

/** Key/value rows for details. */
export function Fields({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[minmax(100px,auto)_1fr] gap-x-3 gap-y-1">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <code title={title} className="font-mono text-[12px] [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div role="status" className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
      <div className="text-muted">{icon ?? <CircleSlash size={18} aria-hidden />}</div>
      <div className="font-medium">{title}</div>
      {children && <div className="max-w-md text-muted">{children}</div>}
    </div>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-2 px-3 py-6 text-muted">
      <Loader2 size={14} className="animate-spin" aria-hidden />
      {label}
    </div>
  );
}

/** Shared error view: distinguishes disconnected, permission-denied and other errors. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = error instanceof ApiError ? error : null;
  const kind = e?.status === 0 ? 'disconnected' : e?.status === 401 || e?.status === 403 ? 'denied' : 'error';
  const icon = kind === 'disconnected' ? <WifiOff size={18} aria-hidden /> : kind === 'denied' ? <Lock size={18} aria-hidden /> : <AlertTriangle size={18} aria-hidden />;
  const title = kind === 'disconnected' ? 'Daemon not reachable' : kind === 'denied' ? 'Permission denied' : 'Something went wrong';
  const body =
    kind === 'disconnected' ? (
      <>
        Start it with <Mono>tokenmind daemon start</Mono>, then retry.
      </>
    ) : kind === 'denied' ? (
      <>
        Your dashboard session has expired or is not allowed. Run <Mono>tokenmind dashboard</Mono> to sign in again.
      </>
    ) : (
      <>
        {e?.message ?? (error instanceof Error ? error.message : 'Unknown error')}
        {e?.correlationId && (
          <div className="mt-1">
            Correlation ID: <Mono>{e.correlationId}</Mono>
          </div>
        )}
      </>
    );
  return (
    <div role="alert" className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
      <div className={kind === 'error' ? 'text-err' : 'text-warn'}>{icon}</div>
      <div className="font-medium">{title}</div>
      <div className="max-w-md text-muted">{body}</div>
      {onRetry && (
        <Button className="mt-1" icon={<RefreshCw size={13} aria-hidden />} onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

/** Renders loading / error / content for a query. */
export function QueryView<T>({ q, children, loadingLabel }: { q: { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => unknown }; children: (data: T) => ReactNode; loadingLabel?: string }) {
  if (q.isLoading) return <Loading label={loadingLabel} />;
  if (q.error && q.data === undefined) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data === undefined) return null;
  return <>{children(q.data)}</>;
}

export function InlineError({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const details = e?.details;
  return (
    <div role="alert" className="rounded-tm border border-err bg-err-soft px-2 py-1.5 text-[12px] text-err">
      {e?.message ?? String((error as Error).message ?? error)}
      {Array.isArray(details) && details.length > 0 && <span> — {(details as Array<{ message?: string; path?: unknown[] }>).map((d) => `${(d.path ?? []).join('.')} ${d.message ?? ''}`.trim()).join('; ')}</span>}
      {e?.correlationId && <span className="ml-1 opacity-75">({e.correlationId})</span>}
    </div>
  );
}

/** Right-hand detail drawer (320px on desktop, full width on narrow screens). Esc closes it. */
export function Drawer({ open, title, onClose, children }: { open: boolean; title: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <aside ref={ref} tabIndex={-1} aria-labelledby={id} className="fixed inset-y-0 right-0 z-30 flex w-full flex-col border-l border-line bg-app shadow-lg outline-none sm:w-[320px] lg:static lg:z-auto lg:shadow-none">
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3">
        <h2 id={id} className="truncate font-semibold">
          {title}
        </h2>
        <button type="button" onClick={onClose} aria-label="Close details" className="rounded p-1 text-muted hover:bg-sunken hover:text-fg">
          <X size={15} />
        </button>
      </header>
      <div className="tm-scroll flex-1 overflow-y-auto p-3">{children}</div>
    </aside>
  );
}

/** Native modal dialog for confirmations. The action runs only on explicit confirm. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  danger,
  busy,
  error,
  requireText,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  error?: unknown;
  requireText?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onCancel={(e) => (e.preventDefault(), onCancel())} className="m-auto w-[min(440px,92vw)] rounded-tm border border-line bg-app p-0 text-fg">
      {open && (
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            if (requireText && inputRef.current?.value !== requireText) return;
            onConfirm();
          }}
        >
          <div className="border-b border-line px-4 py-2.5 font-semibold">{title}</div>
          <div className="space-y-2 px-4 py-3">
            {children}
            {requireText && (
              <label className="block">
                <span className="text-muted">
                  Type <Mono>{requireText}</Mono> to confirm
                </span>
                <input ref={inputRef} className="mt-1 h-7 w-full rounded-tm border border-line bg-panel px-2 font-mono text-[12px]" autoComplete="off" />
              </label>
            )}
            <InlineError error={error} />
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="submit" variant={danger ? 'danger' : 'primary'} busy={busy}>
              {confirmLabel}
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}

/** Labeled form control. The single child input gets an explicit id, label and description. */
export function Field({ label, hint, children, error }: { label: string; hint?: ReactNode; children: ReactNode; error?: string | null }) {
  const id = useId();
  const noteId = `${id}-note`;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': hint || error ? noteId : undefined })
    : children;
  return (
    <div className="block">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <div className="mt-1">{control}</div>
      {hint && !error && (
        <span id={noteId} className="mt-0.5 block text-[12px] text-muted">
          {hint}
        </span>
      )}
      {error && (
        <span id={noteId} role="alert" className="mt-0.5 block text-[12px] text-err">
          {error}
        </span>
      )}
    </div>
  );
}

export const inputClass = 'h-7 rounded-tm border border-line bg-panel px-2 text-[13px] text-fg placeholder:text-muted';

export function Table({ head, children, label }: { head: ReactNode[]; children: ReactNode; label: string }) {
  return (
    <div className="tm-scroll overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-line text-[11px] tracking-wide text-muted uppercase">
            {head.map((h, i) => (
              <th key={i} scope="col" className="px-2 py-1.5 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export const rowClass = 'border-b border-line last:border-0 hover:bg-panel';
export const cellClass = 'px-2 py-1.5 align-top';

/** Small horizontal bar for measured counts. No colour other than the accent. */
export function Bars({ rows, label }: { rows: Array<{ key: string; value: number }>; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul aria-label={label} className="space-y-1">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(90px,150px)_1fr_48px] items-center gap-2">
          <span className="truncate text-muted">{r.key}</span>
          <span className="h-2 rounded-sm bg-sunken">
            <span className="block h-2 rounded-sm bg-accent" style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="text-right font-mono text-[12px]">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}
