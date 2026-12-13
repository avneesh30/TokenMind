import {
  Activity,
  BarChart3,
  Boxes,
  Brain,
  Cpu,
  FolderGit2,
  LayoutDashboard,
  ListChecks,
  Menu,
  Monitor,
  Moon,
  Plug,
  Settings as SettingsIcon,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStatus } from '../api/hooks.ts';
import { ago } from '../lib/format.ts';
import { useLive, type LiveState } from '../lib/live.tsx';
import { useProject } from '../lib/project.tsx';
import { href, ROUTES, type Route } from '../lib/router.ts';
import type { ThemePref } from '../lib/theme.ts';
import { Badge, cx } from './ui.tsx';

const NAV: Record<Route, { label: string; icon: LucideIcon }> = {
  overview: { label: 'Overview', icon: LayoutDashboard },
  projects: { label: 'Projects', icon: FolderGit2 },
  sessions: { label: 'Sessions', icon: Boxes },
  memory: { label: 'Memory', icon: Brain },
  tasks: { label: 'Tasks', icon: ListChecks },
  activity: { label: 'Activity', icon: Activity },
  models: { label: 'Models', icon: Cpu },
  analytics: { label: 'Analytics', icon: BarChart3 },
  integrations: { label: 'Integrations', icon: Plug },
  settings: { label: 'Settings', icon: SettingsIcon },
};

export function Shell({ route, theme, setTheme, demo, children }: { route: Route; theme: ThemePref; setTheme: (t: ThemePref) => void; demo: boolean; children: ReactNode }) {
  // The mobile menu belongs to the route it was opened on, so navigating closes it.
  const [navOpenFor, setNavOpenFor] = useState<Route | null>(null);
  const navOpen = navOpenFor === route;
  const setNavOpen = (open: boolean) => setNavOpenFor(open ? route : null);
  const mainRef = useRef<HTMLElement>(null);
  // Each screen starts at the top.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [route]);

  return (
    <div className="flex h-full flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-tm focus:bg-accent focus:px-2 focus:py-1 focus:text-white">
        Skip to content
      </a>
      {demo && (
        <div role="note" className="shrink-0 border-b border-warn bg-warn-soft px-3 py-1 text-center text-[12px] font-medium text-warn">
          Demo mode: sample data in a separate data directory. Nothing here comes from your real sessions.
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Main"
          className={cx(
            'tm-scroll z-40 w-[220px] shrink-0 overflow-y-auto border-r border-line bg-panel',
            'fixed inset-y-0 left-0 transition-transform md:static md:translate-x-0',
            navOpen ? 'translate-x-0 shadow-lg' : '-translate-x-full',
          )}
        >
          <div className="flex h-10 items-center gap-2 border-b border-line px-3 font-semibold">
            <span aria-hidden className="grid size-5 place-items-center rounded bg-accent text-[11px] text-white">
              T
            </span>
            TokenMind
          </div>
          <ul className="p-1.5">
            {ROUTES.map((r) => {
              const { label, icon: Icon } = NAV[r];
              const active = r === route;
              return (
                <li key={r}>
                  <a
                    href={href(r)}
                    aria-current={active ? 'page' : undefined}
                    className={cx('flex h-7 items-center gap-2 rounded-tm px-2', active ? 'bg-accent-soft font-medium text-accent' : 'text-fg hover:bg-sunken')}
                  >
                    <Icon size={15} aria-hidden />
                    {label}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
        {navOpen && <button type="button" aria-label="Close menu" className="fixed inset-0 z-30 bg-black/30 md:hidden" onClick={() => setNavOpen(false)} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <Toolbar onMenu={() => setNavOpen(true)} theme={theme} setTheme={setTheme} />
          <main ref={mainRef} id="main" tabIndex={-1} className="tm-scroll min-h-0 flex-1 overflow-y-auto outline-none">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}

const LIVE_LABEL: Record<LiveState, { text: string; tone: 'ok' | 'warn' | 'err' | 'neutral' }> = {
  connecting: { text: 'Connecting', tone: 'neutral' },
  live: { text: 'Live', tone: 'ok' },
  reconnecting: { text: 'Reconnecting', tone: 'warn' },
  offline: { text: 'Disconnected', tone: 'err' },
};

function Toolbar({ onMenu, theme, setTheme }: { onMenu: () => void; theme: ThemePref; setTheme: (t: ThemePref) => void }) {
  const { projects, projectId, setProjectId } = useProject();
  const live = useLive();
  const status = useStatus();
  const l = LIVE_LABEL[live.state];
  const next: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' };
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const attached = projects.filter((p) => p.status === 'attached');

  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-app px-2">
      <button type="button" className="rounded p-1 hover:bg-sunken md:hidden" aria-label="Open menu" onClick={onMenu}>
        <Menu size={16} />
      </button>
      <label className="flex min-w-0 items-center gap-1.5">
        <span className="sr-only sm:not-sr-only sm:text-muted">Project</span>
        <select
          className="h-7 max-w-[220px] min-w-0 rounded-tm border border-line bg-panel px-1.5 text-[13px]"
          value={projectId ?? ''}
          onChange={(e) => setProjectId(e.target.value || null)}
          disabled={attached.length === 0}
        >
          {attached.length === 0 && <option value="">No projects</option>}
          {attached.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
      </label>
      <div className="ml-auto flex items-center gap-1.5">
        <span className="hidden sm:inline">
          <Badge tone="accent" title="Native mode: TokenMind observes Claude Code and suggests; it never controls the session.">
            native
          </Badge>
        </span>
        <span className="hidden lg:inline">
          <Badge tone={status.data?.telemetry.state === 'stale' ? 'warn' : 'neutral'} title={status.data?.telemetry.reason ?? 'Context telemetry status'}>
            ctx {status.data?.telemetry.contextOccupancy ?? 'unknown'}
            {status.data?.telemetry.state === 'stale' ? ' · stale' : ''}
          </Badge>
        </span>
        <span role="status" aria-live="polite" title={live.lastMessageAt ? `Last message ${ago(new Date(live.lastMessageAt).toISOString())}` : undefined}>
          <Badge tone={l.tone}>
            <span aria-hidden className={cx('mr-1 inline-block size-1.5 rounded-full', l.tone === 'ok' ? 'bg-ok' : l.tone === 'warn' ? 'bg-warn' : l.tone === 'err' ? 'bg-err' : 'bg-muted')} />
            {l.text}
          </Badge>
        </span>
        <button type="button" onClick={() => setTheme(next[theme])} className="rounded p-1.5 text-muted hover:bg-sunken hover:text-fg" aria-label={`Theme: ${theme}. Switch to ${next[theme]}`} title={`Theme: ${theme}`}>
          <ThemeIcon size={15} />
        </button>
      </div>
    </header>
  );
}
