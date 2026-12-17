/**
 * Pure logic of the TokenMind in-Claude-Code UI: data shapes, data-folder resolution,
 * efficiency rules and the words each card shows. No I/O, no model call, nothing assumed:
 * a value TokenMind does not have is shown as unknown.
 */

import type { CheckRow, ContextPart, ContextReading, DoctorSummary, Snapshot, UiSession } from '../types/index.d.ts';

export type { CheckRow, ContextPart, ContextReading, DoctorSummary, Snapshot, UiSession };

/** Shown in the panel and the check card footers. */
export const CREDIT = 'Developed by Avneesh';
/** Keep in step with .claude-plugin/plugin.json (a unit test checks). */
export const VERSION = '0.4.5';

export const EMPTY_SNAPSHOT: Snapshot = { daemon: 'unknown', checkedAt: 0, detail: 'Not checked yet', data: null };
export const EMPTY_CONTEXT: ContextReading = { percent: null, tokens: null, window: null, costUsd: null, at: 0, measuredAgainst: null, parts: [] };

/** 202852 -> "202.9K", 400000 -> "400K", 1000000 -> "1M", as Claude Code's Context panel writes them. */
export function compactTokens(n: number): string {
  const fmt = (v: number, unit: string) => `${v.toFixed(1).replace(/\.0$/, '')}${unit}`;
  if (n >= 1_000_000) return fmt(n / 1_000_000, 'M');
  if (n >= 1_000) return fmt(n / 1_000, 'K');
  return String(n);
}

/** Share of the window, one decimal: 140800 of 400000 -> "35.2%". */
export function shareOf(tokens: number, window: number | null): string {
  return window ? `${((tokens / window) * 100).toFixed(1)}%` : '–';
}

type UsageLike = {
  context: {
    tokens?: number;
    window: number;
    percent?: number;
    breakdown?: { totalTokens: number; rawMaxTokens: number; percentage: number; categories: Array<{ id?: string; name: string; tokens: number; color: string; kind: string }> };
  };
  cost?: { usd: number };
};

/** Read `$.session.usage()`: the breakdown's compaction window when present, else the model window. */
export function contextFromUsage(u: UsageLike, at: number): ContextReading {
  const b = u.context.breakdown;
  if (b && b.rawMaxTokens > 0) {
    const parts: ContextPart[] = b.categories
      .filter((c) => c.kind === 'used' && c.tokens > 0)
      .sort((x, y) => y.tokens - x.tokens)
      .map((c) => ({ id: c.id ?? c.name, name: c.name, tokens: c.tokens, color: c.color }));
    return { percent: Math.round(b.percentage), tokens: b.totalTokens, window: b.rawMaxTokens, costUsd: u.cost?.usd ?? null, at, measuredAgainst: 'compaction', parts };
  }
  return {
    percent: u.context.percent ?? null,
    tokens: u.context.tokens ?? null,
    window: u.context.window ?? null,
    costUsd: u.cost?.usd ?? null,
    at,
    measuredAgainst: u.context.percent === undefined ? null : 'model',
    parts: [],
  };
}

/** Where the TokenMind daemon keeps daemon.json and auth-token; mirrors packages/core resolveDataDir. */
export function dataDir(env: { TOKENMIND_HOME?: string; HOME?: string; XDG_DATA_HOME?: string; APPDATA?: string }, sysname: string): string | null {
  if (env.TOKENMIND_HOME) return env.TOKENMIND_HOME.replace(/\/+$/, '');
  if (sysname === 'Windows_NT') return env.APPDATA ? `${env.APPDATA}\\TokenMind` : null;
  if (!env.HOME) return null;
  if (sysname === 'Darwin') return `${env.HOME}/Library/Application Support/TokenMind`;
  return `${env.XDG_DATA_HOME ?? `${env.HOME}/.local/share`}/tokenmind`;
}

/** Parse daemon.json + auth-token into a loopback base URL and token, or null when unusable. */
export function daemonTarget(infoText: string, tokenText: string): { baseUrl: string; token: string } | null {
  let info: { host?: unknown; port?: unknown };
  try {
    info = JSON.parse(infoText) as { host?: unknown; port?: unknown };
  } catch {
    return null;
  }
  const token = tokenText.trim();
  if (info.host !== '127.0.0.1' || typeof info.port !== 'number' || !Number.isInteger(info.port) || !/^[0-9a-f]{64}$/.test(token)) return null;
  return { baseUrl: `http://127.0.0.1:${info.port}`, token };
}

// ---- efficiency (§9: deterministic, no model call)

export const RULES = { repeatedReads: 3, failures: 3 } as const;

export type Finding = { id: 'repeated_reads' | 'failures' | 'context_high' | 'handoff'; text: string };

export type Efficiency = {
  findings: Finding[];
  /** Advice built only from the findings above. */
  advice: string | null;
  /** Stable key of what was found, so the same warning is not raised twice. */
  key: string;
};

export function efficiency(s: UiSession | null, ctx: ContextReading): Efficiency {
  const findings: Finding[] = [];
  const e = s?.efficiency;
  if (e) {
    const hot = e.repeatedReads.filter((r) => r.count >= RULES.repeatedReads);
    if (hot.length) {
      const top = hot[0]!;
      findings.push({ id: 'repeated_reads', text: `${shortPath(top.file)} read ${top.count} times unchanged${hot.length > 1 ? ` (+${hot.length - 1} more files)` : ''}` });
    }
    if (e.failures >= RULES.failures) findings.push({ id: 'failures', text: `${e.failures} failed tool calls in this session` });
  }
  // First, so the band (which shows one finding) says what happens at the threshold.
  if (s?.handoff?.suggested) {
    findings.unshift({
      id: 'handoff',
      text: s.settings.autoCompact
        ? 'Checkpoint saved · TokenMind compacts when this turn ends and restores the task'
        : 'Checkpoint saved · restored after compaction, or run /clear for a fresh context',
    });
  }
  if (s && ctx.percent !== null && ctx.percent >= s.settings.prepareThreshold) {
    const past = ctx.percent >= s.settings.handoffThreshold
      ? `the ${s.settings.handoffThreshold}% alert threshold`
      : `the ${s.settings.prepareThreshold}% prepare threshold`;
    findings.push({ id: 'context_high', text: `Context at ${ctx.percent}%, past ${past}` });
  }
  const advice = findings.length === 0
    ? null
    : [
        findings.some((f) => f.id === 'repeated_reads') ? 'reuse what was already read instead of re-reading' : null,
        findings.some((f) => f.id === 'failures') ? 'review the failed attempts before retrying' : null,
        findings.some((f) => f.id === 'context_high') ? (s?.settings.autoCompact ? 'nothing to do: TokenMind compacts at the threshold and restores the task' : s?.handoff?.suggested ? 'nothing to do: after compaction TokenMind restores the task; /clear gives a fully fresh context' : 'nothing to do: TokenMind saves a checkpoint and restores the task after compaction') : null,
      ]
        .filter(Boolean)
        .join('; ');
  const key = findings.map((f) => `${f.id}:${f.id === 'failures' ? Math.floor((e?.failures ?? 0) / RULES.failures) : f.id === 'context_high' || f.id === 'handoff' ? 'on' : (e?.repeatedReads[0]?.file ?? '')}`).join('|');
  return { findings, advice: advice ? advice[0]!.toUpperCase() + advice.slice(1) + '.' : null, key };
}

// ---- words

export function shortPath(p: string): string {
  const parts = p.split('/').filter(Boolean);
  return parts.length <= 2 ? p : `…/${parts.slice(-2).join('/')}`;
}

export function ago(iso: string | null | undefined, now: number): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
}

export function contextLabel(ctx: ContextReading, handoff: number | null): string {
  const h = handoff === null ? '' : ` / ${handoff}%`;
  return ctx.percent === null ? `ctx unknown${h}` : `ctx ${ctx.percent}%${h}`;
}

export type Tone = 'success' | 'warning' | 'error' | 'subtle';

export function contextTone(ctx: ContextReading, s: UiSession | null): Tone {
  if (ctx.percent === null || !s) return 'subtle';
  if (ctx.percent >= s.settings.handoffThreshold) return 'error';
  if (ctx.percent >= s.settings.prepareThreshold) return 'warning';
  return 'success';
}

/** The startup checklist (card 1): each line is a real check with its real result. */
export type ChecklistItem = { ok: boolean | null; text: string };

export function startupChecklist(snap: Snapshot, ctx: ContextReading): ChecklistItem[] {
  const d = snap.data;
  const items: ChecklistItem[] = [{ ok: true, text: 'Plugin loaded' }];
  if (snap.daemon === 'down') return [...items, { ok: false, text: 'TokenMind service not running · run `tokenmind daemon start`' }];
  if (snap.daemon === 'no_project') return [...items, { ok: true, text: 'TokenMind service connected' }, { ok: null, text: 'Project not attached yet (it is on the first hook event)' }];
  if (snap.daemon !== 'ok' || !d) return [...items, { ok: null, text: snap.detail }];
  items.push({ ok: true, text: `Project detected: ${d.project.displayName}` });
  items.push(d.session ? { ok: true, text: `Session #${d.session.sequence} recorded (${d.session.startSource ?? 'start'})` } : { ok: null, text: 'Session not recorded yet' });
  items.push({ ok: true, text: `Memory database connected · ${d.memory.total} record${d.memory.total === 1 ? '' : 's'}` });
  const n = d.memory.injectedRecords ?? 0;
  // Memory is only what the person records (no model writes it), so an empty store says how to add to it.
  items.push({
    ok: n > 0 ? true : null,
    text:
      n > 0
        ? `Memory restore: ${n} record${n === 1 ? '' : 's'} injected (~${d.memory.injectedTokens} tokens, estimate)`
        : d.memory.total === 0
          ? 'Memory restore: nothing stored yet · ask Claude to record a decision, or add one in the dashboard'
          : 'Memory restore: none injected',
  });
  items.push(ctx.percent === null ? { ok: null, text: 'Context monitoring on · waiting for the first reply' } : { ok: true, text: `Context monitoring on · ${ctx.percent}%` });
  const h = d.handoff
  items.push(
    h?.restoredFrom
      ? { ok: true, text: `Continued from a checkpoint after /clear · next checkpoint at ${d.settings.prepareThreshold}%` }
      : { ok: true, text: `${d.settings.autoCompact ? `Auto compact at ${d.settings.handoffThreshold}% on` : 'Task restore after compaction on'} · checkpoint at ${d.settings.prepareThreshold}%${(h?.compactionRestores ?? 0) > 0 ? ` · ${h!.compactionRestores} restored` : ''}` },
  )
  return items;
}

/** One-line band / status text. */
export function bandLine(snap: Snapshot, ctx: ContextReading): string {
  if (snap.daemon === 'down') return 'TokenMind · disconnected · run `tokenmind daemon start`';
  const d = snap.data;
  if (!d) return `TokenMind · ${snap.daemon === 'no_project' ? 'project not attached yet' : snap.detail}`;
  const session = d.session ? `#${d.session.sequence}` : 'no session';
  const ev = d.session ? ` · ev ${d.session.eventCount}` : '';
  return `TokenMind · ${d.project.displayName} · ${session} · ${contextLabel(ctx, d.settings.handoffThreshold)}${ev}`;
}

export function summarizeDoctor(body: { ranAt?: string; results?: CheckRow[] }): DoctorSummary {
  const rows = (body.results ?? []).map((r) => ({ id: r.id, title: r.title, status: r.status, message: r.message, ...(r.fix ? { fix: r.fix } : {}) }));
  const n = (s: CheckRow['status']) => rows.filter((r) => r.status === s).length;
  return { ranAt: body.ranAt ?? '', pass: n('pass'), warn: n('warn'), fail: n('fail'), skip: n('skip'), rows };
}

/** Plain-text doctor report: what the transcript row keeps (shown to the person only). */
export function doctorText(d: DoctorSummary): string {
  const mark = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', skip: 'SKIP' } as const;
  const lines = d.rows.map((r) => `${mark[r.status]}  ${r.title}: ${r.message}${r.fix && r.status !== 'pass' && r.status !== 'skip' ? `\n      fix: ${r.fix}` : ''}`);
  return [`TokenMind check · ${d.pass} pass · ${d.warn} warn · ${d.fail} fail · ${d.skip} skip (later phases) · 0 model tokens`, ...lines].join('\n');
}

export type ParsedDoctor = { pass: number; warn: number; fail: number; skip: number; rows: Array<{ status: CheckRow['status']; text: string; fix?: string }> };

/** Read back the text doctorText wrote, so the command's row can be drawn as a card. Null for any other text. */
export function parseDoctorText(text: string): ParsedDoctor | null {
  const lines = text.split('\n')
  const head = /^TokenMind check · (\d+) pass · (\d+) warn · (\d+) fail · (\d+) skip/.exec(lines[0] ?? '')
  if (!head) return null
  const rows: ParsedDoctor['rows'] = []
  for (const line of lines.slice(1)) {
    const row = /^(PASS|WARN|FAIL|SKIP) {2}(.*)$/.exec(line)
    if (row) rows.push({ status: row[1]!.toLowerCase() as CheckRow['status'], text: row[2]! })
    else if (line.startsWith('      fix: ') && rows.length) rows[rows.length - 1]!.fix = line.slice(11)
  }
  return { pass: Number(head[1]), warn: Number(head[2]), fail: Number(head[3]), skip: Number(head[4]), rows }
}

// ---- commands that show TokenMind CLI output to the person only (no model tokens)

/** The TokenMind CLI the daemon recorded in daemon.json, when it is an absolute script path. */
export function cliPathFrom(infoText: string): string | null {
  try {
    const p = (JSON.parse(infoText) as { cliPath?: unknown }).cliPath
    return typeof p === 'string' && (p.startsWith('/') || /^[A-Za-z]:\\/.test(p)) && /\.(ts|mjs|js)$/.test(p) ? p : null
  } catch {
    return null
  }
}

export type CliCommand = { name: string; description: string; argumentHint?: string; argv: (args: string) => string[] | { usage: string } }

export const CLI_COMMANDS: readonly CliCommand[] = [
  { name: 'tokenmind-status', description: 'TokenMind status: service, project, sessions, context (no model tokens)', argv: () => ['status'] },
  { name: 'tokenmind-context', description: "This project's context use, as Claude Code reported it (no model tokens)", argv: () => ['context'] },
  { name: 'tokenmind-sessions', description: 'Recent TokenMind sessions of this project (no model tokens)', argv: () => ['sessions'] },
  { name: 'tokenmind-logs', description: 'Recent TokenMind events and hook errors (no model tokens)', argv: () => ['logs'] },
  {
    name: 'tokenmind-memory',
    description: "Search this project's TokenMind memory (no model tokens)",
    argumentHint: '<words to search>',
    argv: (args) => (args.trim() ? ['memory', 'search', args.trim().slice(0, 500)] : { usage: 'Usage: /tokenmind-memory <words to search>' }),
  },
  { name: 'tokenmind-checkpoint', description: 'Save a TokenMind checkpoint of this task now (no model tokens)', argv: () => ['checkpoint'] },
  {
    name: 'tokenmind-handoff',
    description: 'Get this task ready to continue after /clear; "cancel" calls it off (no model tokens)',
    argumentHint: '[cancel]',
    argv: (args) => (args.trim() === '' ? ['handoff'] : args.trim() === 'cancel' ? ['handoff', 'cancel'] : { usage: 'Usage: /tokenmind-handoff [cancel]' }),
  },
  { name: 'tokenmind-continuation', description: 'Show the continuation packet of the latest checkpoint, to read or copy (no model tokens)', argv: () => ['continuation'] },
  { name: 'tokenmind-ledger', description: "This session's token ledger: tokens per request, compactions and accuracy signals (no model tokens)", argv: () => ['ledger'] },
  { name: 'tokenmind-floor', description: 'What every request carries before the conversation, by connector and plugin, and which you used (no model tokens)', argv: () => ['floor'] },
  { name: 'tokenmind-dashboard', description: 'Open the TokenMind dashboard in your browser (no model tokens)', argv: () => ['dashboard'] },
]

export function cliCommand(name: string): CliCommand {
  const c = CLI_COMMANDS.find((x) => x.name === name)
  if (!c) throw new Error(`unknown TokenMind command ${name}`)
  return c
}

/** What the command row shows for a finished CLI run. */
export function cliText(r: { exitCode: number; stdout: string; stderr: string }): string {
  const out = r.stdout.trim()
  if (out) return out
  const err = r.stderr.trim()
  return err ? `TokenMind: ${err.split('\n').slice(-3).join('\n')}` : `TokenMind: the command exited with code ${r.exitCode} and printed nothing.`
}

export const CLI_NOT_FOUND =
  'TokenMind: the TokenMind service is not installed. Install it once with `npm install -g tokenmind` (Node.js 24 or newer); the plugin then starts it by itself.'

/** "none injected" or "3 injected (~210 tokens)": what TokenMind put into this session's context. */
export function memoryInjected(m: { injectedTokens: number; injectedRecords?: number }): string {
  const n = m.injectedRecords ?? 0;
  return n > 0 ? `${n} injected (~${m.injectedTokens} tokens)` : 'none injected';
}

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The handoff line under the context meter: what TokenMind has done, in plain words. */
export function handoffLine(d: UiSession, ctx: ContextReading): { text: string; tone: 'warning' | 'success' | null } {
  const h = d.handoff;
  const restores = h?.compactionRestores ?? 0
  const restored = restores > 0 ? ` · task restored after ${restores} compaction${restores === 1 ? '' : 's'}` : ''
  if (h?.suggested) {
    const then = d.settings.autoCompact ? 'TokenMind compacts when this turn ends and restores the task' : 'restored after compaction, or /clear for a fresh context'
    return { text: `Checkpoint saved${h.checkpoint ? ` at ${clock(h.checkpoint.createdAt)}` : ''} · ${then}`, tone: 'warning' };
  }
  if (h?.checkpoint) return { text: `Checkpoint saved at ${clock(h.checkpoint.createdAt)} · TokenMind restores the task after compaction`, tone: null };
  if (h?.restoredFrom) return { text: `Continued from the checkpoint of ${clock(h.restoredFrom.createdAt)}${restored}`, tone: 'success' };
  if (restores > 0) return { text: `Task restored after ${restores} compaction${restores === 1 ? '' : 's'} · checkpoint at ${d.settings.prepareThreshold}%`, tone: 'success' };
  const of = ctx.measuredAgainst === 'compaction' ? ' of the auto-compact window' : '';
  if (d.settings.autoCompact) return { text: `Checkpoint at ${d.settings.prepareThreshold}%${of} · TokenMind compacts at ${d.settings.handoffThreshold}% and restores the task`, tone: null };
  return { text: `Checkpoint at ${d.settings.prepareThreshold}%${of} · task restored after compaction`, tone: null };
}

/** The Handoff row of the panel. */
export function handoffState(d: UiSession): string {
  const h = d.handoff;
  if (!h) return 'Unknown (older TokenMind service)';
  if (h.suggested) return d.settings.autoCompact ? 'Checkpoint saved · compacting when this turn ends' : 'Checkpoint saved · restores after compaction';
  if (h.checkpoint) return 'Checkpoint ready';
  if (h.restoredFrom) return 'Continued from checkpoint';
  if ((h.compactionRestores ?? 0) > 0) return `Restored after ${h.compactionRestores} compaction${h.compactionRestores === 1 ? '' : 's'}`;
  return d.settings.autoCompact ? `Watching · compacts at ${d.settings.handoffThreshold}%` : 'Watching · restores after compaction';
}

/** When an automatic compaction may run again: armed, and the earliest time of the next try. */
export type CompactGate = { armed: boolean; retryAt: number };
export const COMPACT_GATE: CompactGate = { armed: true, retryAt: 0 };
/** After a compaction ran or was refused, no second one for this long, even if the context stays high. */
export const COMPACT_COOLDOWN_MS = 5 * 60_000;
/** After a try that could not run (a turn was under way), the next try waits this long. */
export const COMPACT_RETRY_MS = 30_000;

/**
 * Whether TokenMind compacts the conversation now (setting `autoCompact`). Only at or above the handoff threshold,
 * only once until the context has fallen below the prepare threshold again (so a compaction that leaves the
 * context high does not loop), and never on an unknown figure. No model call: the figure is Claude Code's own.
 */
export function autoCompactDecision(d: UiSession | null, ctx: ContextReading, gate: CompactGate, now: number): 'compact' | 'rearm' | 'wait' {
  if (!d?.settings.autoCompact || ctx.percent === null) return 'wait';
  if (ctx.percent < d.settings.prepareThreshold) return gate.armed ? 'wait' : 'rearm';
  if (gate.armed && ctx.percent >= d.settings.handoffThreshold && now >= gate.retryAt) return 'compact';
  return 'wait';
}

/** What the summarizer is asked to keep when TokenMind compacts. */
export const COMPACT_INSTRUCTIONS =
  'Keep the current task: its objective, the steps done and still to do, the files being changed, the latest test and build results, and any unresolved errors. TokenMind adds its own checkpoint of the task after the compaction.'

// ---- the prompt cache after a break

/** The main conversation's last request: when it went out, how long the cache keeps it, what the next one re-sends. */
export type CacheState = { at: number; ttlMs: number; tokens: number }

/** Below this, a cold cache costs too little to bring up. */
export const COLD_MIN_TOKENS = 50_000

type StepUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null | undefined

/**
 * The cache state after a request sent at `at`. A write names its lifetime (the shorter when both);
 * a request that only read keeps the lifetime of the last write. Null when nothing says how long.
 */
export function cacheAfter(at: number, usage: StepUsage, prev: CacheState | null): CacheState | null {
  if (!usage) return prev
  const n = (v: number | undefined) => (typeof v === 'number' && v > 0 ? v : 0)
  const tokens = n(usage.input_tokens) + n(usage.cache_read_input_tokens) + n(usage.cache_creation_input_tokens) + n(usage.output_tokens)
  const ttlMs = n(usage.ephemeral_5m_input_tokens) ? 300_000 : n(usage.ephemeral_1h_input_tokens) ? 3_600_000 : prev?.ttlMs
  return ttlMs ? { at, ttlMs, tokens } : null
}

/** Whether the cache has expired with a context large enough that the next message re-writes it at a cost. */
export function cacheCold(c: CacheState | null, now: number): boolean {
  return !!c && c.tokens >= COLD_MIN_TOKENS && now - c.at > c.ttlMs
}

function idle(ms: number): string {
  const m = Math.floor(ms / 60_000)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`
}

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n.toLocaleString('en-US'))

/** The band's line once the cache went cold: what the next message costs, and how to start small instead. */
export function coldLine(c: CacheState, now: number, canHandoff: boolean): string {
  const fix = canHandoff ? 'to start small, run /tokenmind-handoff, then /clear' : 'run /clear to start small'
  return `Cache expired (idle ${idle(now - c.at)}): your next message re-writes ~${k(c.tokens)} tokens · ${fix}`
}
