import { describe, expect, it } from 'vitest';
import { AUTH, testServer } from './helpers.ts';

describe('daemon security', () => {
  it('serves health without a token but nothing else', async () => {
    const { app } = await testServer();
    expect((await app.inject({ method: 'GET', url: '/api/v1/health' })).statusCode).toBe(200);
    const res = await app.inject({ method: 'GET', url: '/api/v1/status' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toMatchObject({ code: 'unauthorized' });
    expect(res.json().error.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('rejects a wrong token of any length', async () => {
    const { app } = await testServer();
    for (const t of ['b'.repeat(64), 'short', '']) {
      expect((await app.inject({ method: 'GET', url: '/api/v1/status', headers: { authorization: `Bearer ${t}` } })).statusCode).toBe(401);
    }
  });

  it('rejects non-loopback Host headers (DNS rebinding)', async () => {
    const { app } = await testServer();
    const res = await app.inject({ method: 'GET', url: '/api/v1/health', headers: { host: 'evil.example:47821' } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden_host');
    expect((await app.inject({ method: 'GET', url: '/api/v1/health', headers: { host: '127.0.0.1:47821' } })).statusCode).toBe(200);
  });

  it('rejects browser origins that are not allowed', async () => {
    const { app } = await testServer({ allowedOrigins: ['http://127.0.0.1:5173'] });
    expect((await app.inject({ method: 'GET', url: '/api/v1/status', headers: { ...AUTH, origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/status', headers: { ...AUTH, origin: 'http://127.0.0.1:5173' } })).statusCode).toBe(200);
  });

  it('sends restrictive headers and no CORS headers', async () => {
    const { app } = await testServer();
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('returns structured 404s', async () => {
    const { app } = await testServer();
    const res = await app.inject({ method: 'GET', url: '/api/v1/nope', headers: AUTH });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('not_found');
  });
});
