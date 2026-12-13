import { readAuthToken, readDaemonInfo, type DaemonInfo, type RuntimePaths } from './paths.ts';

export interface DaemonResponse<T = unknown> {
  ok: boolean;
  status: number;
  body: T;
  latencyMs: number;
}

/** Minimal HTTP client for the local daemon. Reads port and token from the data directory. */
export class DaemonClient {
  readonly info: DaemonInfo;
  private readonly token: string | null;
  private readonly timeoutMs: number;

  private constructor(info: DaemonInfo, token: string | null, timeoutMs: number) {
    this.info = info;
    this.token = token;
    this.timeoutMs = timeoutMs;
  }

  static async fromPaths(paths: RuntimePaths, timeoutMs = 2000): Promise<DaemonClient | null> {
    const info = await readDaemonInfo(paths);
    if (!info) return null;
    return new DaemonClient(info, await readAuthToken(paths), timeoutMs);
  }

  get baseUrl(): string {
    return `http://${this.info.host}:${this.info.port}`;
  }

  async request<T = unknown>(method: string, path: string, opts: { body?: unknown; auth?: boolean } = {}): Promise<DaemonResponse<T>> {
    const headers: Record<string, string> = {};
    if (opts.auth !== false && this.token) headers.authorization = `Bearer ${this.token}`;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const t0 = performance.now();
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    const body = parseBody(text);
    return { ok: res.ok, status: res.status, body: body as T, latencyMs: Math.round(performance.now() - t0) };
  }
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
