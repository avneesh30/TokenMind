import { randomBytes } from 'node:crypto';

/** Short-lived, single-use WebSocket tickets, so the long-lived token never appears in a URL. */
export class TicketStore {
  private readonly tickets = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs = 30_000) {
    this.ttlMs = ttlMs;
  }

  issue(now = Date.now()): { ticket: string; expiresAt: string } {
    this.sweep(now);
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, now + this.ttlMs);
    return { ticket, expiresAt: new Date(now + this.ttlMs).toISOString() };
  }

  consume(ticket: string | undefined, now = Date.now()): boolean {
    if (!ticket) return false;
    const exp = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return exp !== undefined && exp > now;
  }

  private sweep(now: number): void {
    for (const [t, exp] of this.tickets) if (exp <= now) this.tickets.delete(t);
  }
}
