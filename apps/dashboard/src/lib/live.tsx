import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { post } from '../api/client.ts';

export interface LiveEvent {
  eventId: string;
  cursor: number;
  type: string;
  projectId: string | null;
  sessionId: string | null;
  timestamp: string;
  payload: unknown;
}

export type LiveState = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface LiveCtx {
  state: LiveState;
  cursor: number | null;
  /** Newest first, capped. Events received over the socket since the page opened. */
  recent: LiveEvent[];
  lastMessageAt: number | null;
}

const Ctx = createContext<LiveCtx>({ state: 'connecting', cursor: null, recent: [], lastMessageAt: null });
const MAX_RECENT = 300;

/**
 * One WebSocket for the whole app. Uses a single-use ticket (no token in the URL), resubscribes from
 * the last cursor after a drop so no event is missed, and refreshes affected queries on new events.
 */
export function LiveProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');
  const [recent, setRecent] = useState<LiveEvent[]>([]);
  const [lastMessageAt, setLastMessageAt] = useState<number | null>(null);
  const cursorRef = useRef<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let pending: LiveEvent[] = [];

    const flush = () => {
      flushTimer = undefined;
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      setRecent((r) => [...batch.reverse(), ...r].slice(0, MAX_RECENT));
      void qc.invalidateQueries({ queryKey: ['status'] });
      void qc.invalidateQueries({ queryKey: ['sessions'] });
      void qc.invalidateQueries({ queryKey: ['events'] });
      void qc.invalidateQueries({ queryKey: ['analytics'] });
      if (batch.some((e) => e.type === 'project_attached')) void qc.invalidateQueries({ queryKey: ['projects'] });
      if (batch.some((e) => e.type.startsWith('session_'))) void qc.invalidateQueries({ queryKey: ['conversations'] });
    };

    const connect = async () => {
      if (stopped) return;
      setState(attempt === 0 ? 'connecting' : 'reconnecting');
      let ticket: string;
      try {
        ticket = (await post<{ ticket: string }>('/api/v1/ws-ticket')).ticket;
      } catch {
        return retry();
      }
      if (stopped) return;
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/api/v1/ws?ticket=${encodeURIComponent(ticket)}`);
      ws.onopen = () => {
        ws?.send(JSON.stringify(cursorRef.current === null ? { type: 'subscribe' } : { type: 'subscribe', cursor: cursorRef.current }));
        pingTimer = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'ping' })), 25_000);
      };
      ws.onmessage = (m) => {
        setLastMessageAt(Date.now());
        let msg: { type?: string; cursor?: number } & Partial<LiveEvent>;
        try {
          msg = JSON.parse(String(m.data)) as typeof msg;
        } catch {
          return;
        }
        if (msg.type === 'ready') {
          attempt = 0;
          setState('live');
          if (typeof msg.cursor === 'number') {
            cursorRef.current = Math.max(cursorRef.current ?? 0, msg.cursor);
            setCursor(cursorRef.current);
          }
          // After a reconnect, refetch everything once in case the replay limit was hit.
          void qc.invalidateQueries();
          return;
        }
        if (msg.type === 'pong' || msg.type === 'error') return;
        if (typeof msg.cursor === 'number' && typeof msg.eventId === 'string') {
          if (cursorRef.current !== null && msg.cursor <= cursorRef.current) return;
          cursorRef.current = msg.cursor;
          setCursor(msg.cursor);
          pending.push(msg as LiveEvent);
          flushTimer ??= setTimeout(flush, 250);
        }
      };
      ws.onclose = () => {
        clearInterval(pingTimer);
        retry();
      };
      ws.onerror = () => ws?.close();
    };

    const retry = () => {
      if (stopped) return;
      attempt += 1;
      setState(attempt > 5 ? 'offline' : 'reconnecting');
      const delay = Math.min(30_000, 500 * 2 ** Math.min(attempt, 6));
      retryTimer = setTimeout(() => void connect(), delay);
    };

    void connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearTimeout(flushTimer);
      clearInterval(pingTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [enabled, qc]);

  return <Ctx.Provider value={{ state, cursor, recent, lastMessageAt }}>{children}</Ctx.Provider>;
}

export const useLive = () => useContext(Ctx);
