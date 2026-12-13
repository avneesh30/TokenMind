import { randomBytes } from 'node:crypto';

export const SESSION_COOKIE = 'tm_session';
const CODE_TTL_MS = 60_000;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Browser access without putting the long-lived token in a URL (§14):
 * the CLI asks for a one-time code (token-authenticated), opens the dashboard with the code in the
 * URL fragment (never sent to the server or logged), and the page exchanges it for an HttpOnly,
 * SameSite=Strict session cookie.
 */
export class BrowserAuth {
  private readonly codes = new Map<string, number>();
  private readonly sessions = new Map<string, number>();

  issueCode(now = Date.now()): { code: string; expiresAt: string } {
    this.sweep(now);
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, now + CODE_TTL_MS);
    return { code, expiresAt: new Date(now + CODE_TTL_MS).toISOString() };
  }

  /** Single use: a code works once, then never again. */
  exchange(code: string, now = Date.now()): { sessionId: string; maxAgeSec: number } | null {
    const exp = this.codes.get(code);
    this.codes.delete(code);
    if (exp === undefined || exp <= now) return null;
    const sessionId = randomBytes(32).toString('base64url');
    this.sessions.set(sessionId, now + SESSION_TTL_MS);
    return { sessionId, maxAgeSec: SESSION_TTL_MS / 1000 };
  }

  valid(sessionId: string | undefined, now = Date.now()): boolean {
    if (!sessionId) return false;
    const exp = this.sessions.get(sessionId);
    if (exp === undefined) return false;
    if (exp <= now) {
      this.sessions.delete(sessionId);
      return false;
    }
    return true;
  }

  revoke(sessionId: string | undefined): void {
    if (sessionId) this.sessions.delete(sessionId);
  }

  private sweep(now: number): void {
    for (const [c, exp] of this.codes) if (exp <= now) this.codes.delete(c);
    for (const [s, exp] of this.sessions) if (exp <= now) this.sessions.delete(s);
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

export function sessionCookie(value: string, maxAgeSec: number): string {
  return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}
