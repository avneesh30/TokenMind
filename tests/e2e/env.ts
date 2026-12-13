import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Throwaway data directory shared by global setup, the tests and teardown. Never the real one. */
export const E2E_HOME = path.join(os.tmpdir(), 'tokenmind-e2e');
export const DEMO_DIR = path.join(E2E_HOME, 'demo');
export const CLI = path.resolve('apps/cli/src/main.ts');

export function daemon(): { baseUrl: string; token: string } {
  const info = JSON.parse(readFileSync(path.join(DEMO_DIR, 'daemon.json'), 'utf8')) as { host: string; port: number };
  return { baseUrl: `http://${info.host}:${info.port}`, token: readFileSync(path.join(DEMO_DIR, 'auth-token'), 'utf8').trim() };
}

/** Call the daemon API with the local token, as the CLI and plugin do. */
export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const d = daemon();
  const res = await fetch(`${d.baseUrl}${url}`, {
    method,
    headers: { authorization: `Bearer ${d.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

export async function signInUrl(route = ''): Promise<string> {
  const { body } = await api<{ code: string }>('POST', '/api/v1/auth/bootstrap');
  return `${daemon().baseUrl}/#auth=${encodeURIComponent(body.code)}${route}`;
}
