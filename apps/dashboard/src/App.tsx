import { useQuery } from '@tanstack/react-query';
import { KeyRound, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, get, post } from './api/client.ts';
import { useStatus } from './api/hooks.ts';
import { Shell } from './components/Shell.tsx';
import { Button, Loading, Mono } from './components/ui.tsx';
import { LiveProvider } from './lib/live.tsx';
import { ProjectProvider } from './lib/project.tsx';
import { useRoute, type Route } from './lib/router.ts';
import { useTheme } from './lib/theme.ts';
import { Activity } from './screens/Activity.tsx';
import { Analytics } from './screens/Analytics.tsx';
import { Integrations } from './screens/Integrations.tsx';
import { Memory } from './screens/Memory.tsx';
import { Models } from './screens/Models.tsx';
import { Overview } from './screens/Overview.tsx';
import { Projects } from './screens/Projects.tsx';
import { Sessions } from './screens/Sessions.tsx';
import { Settings } from './screens/Settings.tsx';
import { Tasks } from './screens/Tasks.tsx';

const SCREENS: Record<Route, () => React.JSX.Element> = {
  overview: Overview,
  projects: Projects,
  sessions: Sessions,
  memory: Memory,
  tasks: Tasks,
  activity: Activity,
  models: Models,
  analytics: Analytics,
  integrations: Integrations,
  settings: Settings,
};

/**
 * Sign-in: `tokenmind dashboard` opens /#auth=<one-time code>. The fragment never reaches the server
 * or its logs; the page exchanges it for an HttpOnly session cookie and removes it from the address bar.
 */
function useSignIn(): { state: 'checking' | 'signed-in' | 'signed-out' | 'unreachable'; error: string | null; retry: () => void } {
  const [exchange, setExchange] = useState<{ done: boolean; error: string | null }>(() => ({ done: !location.hash.startsWith('#auth='), error: null }));
  useEffect(() => {
    if (exchange.done) return;
    const code = decodeURIComponent(location.hash.slice('#auth='.length));
    history.replaceState(null, '', `${location.pathname}${location.search}#/overview`);
    post('/api/v1/auth/exchange', { code })
      .then(() => setExchange({ done: true, error: null }))
      .catch((e: unknown) => setExchange({ done: true, error: e instanceof ApiError ? e.message : 'Sign-in failed' }));
  }, [exchange.done]);

  const session = useQuery({ queryKey: ['auth'], enabled: exchange.done, retry: false, queryFn: () => get<{ authenticated: boolean }>('/api/v1/auth/session') });
  const state = !exchange.done || session.isLoading ? 'checking' : session.data?.authenticated ? 'signed-in' : session.error instanceof ApiError && session.error.status === 0 ? 'unreachable' : 'signed-out';
  return { state, error: exchange.error, retry: () => void session.refetch() };
}

export function App() {
  const [theme, setTheme] = useTheme();
  const route = useRoute();
  const auth = useSignIn();

  if (auth.state === 'checking') return <Loading label="Connecting to TokenMind…" />;
  if (auth.state !== 'signed-in') return <SignedOut unreachable={auth.state === 'unreachable'} error={auth.error} retry={auth.retry} />;

  const Screen = SCREENS[route];
  return (
    <LiveProvider enabled>
      <ProjectProvider>
        <DemoAware>{(demo) => <Shell route={route} theme={theme} setTheme={setTheme} demo={demo}><Screen key={route} /></Shell>}</DemoAware>
      </ProjectProvider>
    </LiveProvider>
  );
}

function DemoAware({ children }: { children: (demo: boolean) => React.ReactNode }) {
  const status = useStatus();
  return <>{children(status.data?.demo === true)}</>;
}

function SignedOut({ unreachable, error, retry }: { unreachable: boolean; error: string | null; retry: () => void }) {
  return (
    <div className="grid h-full place-items-center p-4">
      <div className="w-[min(420px,100%)] rounded-tm border border-line bg-panel p-5">
        <h1 className="mb-2 flex items-center gap-2 text-[14px] font-semibold">
          {unreachable ? <WifiOff size={16} className="text-warn" aria-hidden /> : <KeyRound size={16} className="text-accent" aria-hidden />}
          {unreachable ? 'TokenMind daemon not reachable' : 'Sign in to the TokenMind dashboard'}
        </h1>
        {error && (
          <p role="alert" className="mb-2 text-err">
            {error}
          </p>
        )}
        {unreachable ? (
          <p className="text-muted">
            Start it with <Mono>tokenmind daemon start</Mono>.
          </p>
        ) : (
          <p className="text-muted">
            The dashboard only opens from your terminal, so no other website or user can read your data. Run <Mono>tokenmind dashboard</Mono> to open a signed-in window.
          </p>
        )}
        <Button className="mt-3" onClick={retry}>
          Check again
        </Button>
      </div>
    </div>
  );
}
