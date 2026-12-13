import { useEffect, useState } from 'react';

export const ROUTES = ['overview', 'projects', 'sessions', 'memory', 'tasks', 'activity', 'models', 'analytics', 'integrations', 'settings'] as const;
export type Route = (typeof ROUTES)[number];

function parse(hash: string): Route {
  const name = hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
  return (ROUTES as readonly string[]).includes(name) ? (name as Route) : 'overview';
}

/** Hash routing (#/sessions). The fragment is never sent to the server. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const href = (r: Route) => `#/${r}`;
export const navigate = (r: Route) => {
  window.location.hash = `/${r}`;
};
