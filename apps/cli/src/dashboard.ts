import { spawn } from 'node:child_process';
import type { DaemonClient } from '@tokenmind/core';

export const DEV_DASHBOARD_URL = 'http://127.0.0.1:5173';

/**
 * A one-time sign-in URL. The code sits in the URL fragment, which browsers never send to a server,
 * expires in 60 seconds and works once.
 */
export async function dashboardUrl(client: DaemonClient, base = client.baseUrl): Promise<string> {
  const r = await client.request<{ code?: string; error?: { message: string } }>('POST', '/api/v1/auth/bootstrap');
  if (!r.ok || !r.body.code) throw new Error(`could not create a sign-in code: ${r.body.error?.message ?? `HTTP ${r.status}`}`);
  return `${base}/#auth=${encodeURIComponent(r.body.code)}`;
}

export async function dashboardBuilt(client: DaemonClient): Promise<boolean> {
  try {
    const res = await fetch(`${client.baseUrl}/`, { signal: AbortSignal.timeout(3000) });
    return res.ok && (res.headers.get('content-type') ?? '').includes('text/html');
  } catch {
    return false;
  }
}

/** Open a URL in the default browser. Arguments are passed as an array: no shell. */
export function openInBrowser(url: string): Promise<boolean> {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
      child.on('error', () => resolve(false));
      child.on('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}
