import type { StoredEvent } from '../api/types.ts';
import { eventSummary, shortId, time } from '../lib/format.ts';
import { Badge, cx, Mono } from './ui.tsx';

export function latency(ms: number | null): string {
  if (ms === null) return '—';
  return ms < 1 ? '<1ms' : `${Math.round(ms)}ms`;
}

export function isErrorEvent(e: StoredEvent): boolean {
  return e.hookEventName === 'PostToolUseFailure' || e.hookEventName === 'StopFailure' || e.type.endsWith('_failed') || e.type === 'error';
}

export function isAuditEvent(e: StoredEvent): boolean {
  return e.type !== 'hook';
}

/** Compact event rows. Clicking selects an event for the detail drawer. */
export function EventList({ events, onSelect, selectedId, compact }: { events: StoredEvent[]; onSelect?: (e: StoredEvent) => void; selectedId?: string | null; compact?: boolean }) {
  return (
    <ul className="divide-y divide-line" aria-label="Events">
      {events.map((e) => {
        const err = isErrorEvent(e);
        const body = (
          <>
            <span className="w-[70px] shrink-0 font-mono text-[12px] text-muted" title={`occurred ${e.occurredAt}`}>
              {time(e.occurredAt)}
            </span>
            {compact ? (
              err && <span aria-label="error" className="size-1.5 shrink-0 rounded-full bg-err" />
            ) : (
              <span className="w-[130px] shrink-0 truncate">
                <Badge tone={err ? 'err' : e.type === 'hook' ? 'neutral' : 'accent'}>{e.type === 'hook' ? e.hookEventName : e.type}</Badge>
              </span>
            )}
            <span className="min-w-0 flex-1 truncate">{eventSummary(e)}</span>
            {!compact && (
              <span className="hidden w-[80px] shrink-0 text-right sm:inline">
                <Mono title={e.sessionId ?? undefined}>{shortId(e.sessionId)}</Mono>
              </span>
            )}
            {!compact && <span className="hidden w-[60px] shrink-0 text-right font-mono text-[12px] text-muted md:inline">{latency(e.handlerLatencyMs)}</span>}
          </>
        );
        return (
          <li key={e.id}>
            {onSelect ? (
              <button type="button" onClick={() => onSelect(e)} aria-pressed={selectedId === e.id} className={cx('flex w-full items-center gap-2 px-2 py-1 text-left hover:bg-panel', selectedId === e.id && 'bg-accent-soft')}>
                {body}
              </button>
            ) : (
              <div className="flex items-center gap-2 px-2 py-1">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
