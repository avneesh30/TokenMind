/**
 * Best-effort secret redaction before anything is stored (master prompt §14).
 * Redaction is not a guarantee; exclusions and consent still apply.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:private-key]'],
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, '[REDACTED:anthropic-key]'],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g, '[REDACTED:api-key]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED:aws-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, '[REDACTED:github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, '[REDACTED:github-token]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack-token]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED:jwt]'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 [REDACTED]'],
  [
    /\b([A-Za-z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY)[A-Za-z0-9_]*)(\s*[=:]\s*)(["']?)[^\s"',;]{4,}\3/gi,
    '$1$2$3[REDACTED]$3',
  ],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)[^@\s/]+@/gi, '$1[REDACTED]@'],
];

export function redactString(input: string): string {
  let out = input;
  for (const [re, replacement] of PATTERNS) out = out.replace(re, replacement);
  return out;
}

export interface RedactOptions {
  /** Strings longer than this are truncated after redaction. */
  maxStringLength?: number;
  maxDepth?: number;
}

/** Redact every string in a JSON-like value; truncate long strings; cap depth. */
export function redactValue(value: unknown, opts: RedactOptions = {}, depth = 0): unknown {
  const maxLen = opts.maxStringLength ?? 4000;
  const maxDepth = opts.maxDepth ?? 8;
  if (typeof value === 'string') {
    const r = redactString(value);
    return r.length > maxLen ? `${r.slice(0, maxLen)}…[truncated ${r.length - maxLen} chars]` : r;
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= maxDepth) return '[truncated: depth]';
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redactValue(v, opts, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactValue(v, opts, depth + 1);
  }
  return out;
}
