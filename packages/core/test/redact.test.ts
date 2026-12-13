import { describe, expect, it } from 'vitest';
import { redactString, redactValue } from '../src/index.ts';

// Fixtures are synthetic and not real credentials.
const FAKE_ANTHROPIC = 'sk-ant-' + 'api03-' + 'x'.repeat(24);
const FAKE_GITHUB = 'ghp_' + 'a'.repeat(36);
const FAKE_AWS = 'AKIA' + 'B'.repeat(16);

describe('redaction', () => {
  it('redacts common token formats', () => {
    const out = redactString(`key ${FAKE_ANTHROPIC} gh ${FAKE_GITHUB} aws ${FAKE_AWS}`);
    expect(out).not.toContain(FAKE_ANTHROPIC);
    expect(out).not.toContain(FAKE_GITHUB);
    expect(out).not.toContain(FAKE_AWS);
  });

  it('redacts secret-looking assignments and URL credentials', () => {
    expect(redactString('DB_PASSWORD=hunter2hunter2')).toBe('DB_PASSWORD=[REDACTED]');
    expect(redactString('api_key: "abcd1234efgh"')).toBe('api_key: "[REDACTED]"');
    expect(redactString('postgres://admin:s3cretpw@db.local/app')).toBe('postgres://admin:[REDACTED]@db.local/app');
  });

  it('redacts bearer tokens and private keys', () => {
    expect(redactString('Authorization: Bearer abcdefghijklmnopqrstuvwxyz')).toBe('Authorization: Bearer [REDACTED]');
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----';
    expect(redactString(pem)).toBe('[REDACTED:private-key]');
  });

  it('leaves ordinary text alone', () => {
    expect(redactString('const total = items.length; // token budget')).toBe('const total = items.length; // token budget');
  });

  it('walks nested values and truncates long strings', () => {
    const nested = redactValue({ a: [{ b: `x ${FAKE_GITHUB}` }] }) as { a: Array<{ b: string }> };
    expect(nested.a[0]?.b).toBe('x [REDACTED:github-token]');
    const long = redactValue({ long: 'y'.repeat(50) }, { maxStringLength: 10 }) as { long: string };
    expect(long.long).toMatch(/^y{10}…\[truncated 40 chars\]$/);
  });
});
