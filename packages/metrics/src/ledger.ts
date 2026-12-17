/**
 * The token ledger of one Claude Code session, read from its transcript (JSONL), with no model call.
 *
 * - Usage is counted once per API message (`message.id`): one message spans several transcript lines.
 * - Subagent (sidechain) requests are kept apart from the main conversation.
 * - Accuracy signals compare the work just before and just after each compaction: files read again that
 *   had not changed, failed tool calls, and prompts that correct the work. They are signals, not a score.
 */

export type TokenCounts = { input: number; cacheWrite: number; cacheRead: number; output: number };

export type Signals = {
  toolCalls: number;
  toolErrors: number;
  /** Reads of a file that was read before and not written by Claude since. */
  reReads: number;
  prompts: number;
  /** Prompts that read as a correction ("wrong", "galat", "undo"): estimated from words. */
  corrections: number;
};

export type BoundaryReport = {
  kind: 'compaction';
  at: string | null;
  trigger: string | null;
  /** Context of the last request before, and the first after (tokens sent as input). */
  contextBefore: number | null;
  contextAfter: number | null;
  /** The last `WINDOW_TOOLS` tool calls and `WINDOW_PROMPTS` prompts before the boundary, and the first after. */
  before: Signals;
  after: Signals;
  /** Of the re-reads after: files read before this boundary, so read again because the context lost them. */
  reReadsOfEarlierFiles: number;
};

export type SessionLedger = {
  requests: number;
  tokens: TokenCounts;
  subagent: { requests: number; tokens: TokenCounts };
  models: Record<string, number>;
  /** Tokens sent as input per request: the whole conversation each time. */
  context: { first: number | null; average: number | null; median: number | null; p90: number | null; max: number | null };
  boundaries: BoundaryReport[];
  signals: Signals;
  /**
   * Requests that wrote the whole conversation to the cache again because the cache had expired
   * while the session sat idle (a gap longer than the last write's lifetime), with a context of
   * 50k tokens or more. A cache write costs more than a cache read.
   */
  coldStarts: { requests: number; tokensRewritten: number; idleMinutes: number[] };
  /** Command outputs TokenMind shortened, and the characters it left out of the conversation. */
  trimmed: { outputs: number; charsLeftOut: number };
  lines: { read: number; unreadable: number };
  firstAt: string | null;
  lastAt: string | null;
};

export const WINDOW_TOOLS = 30;
export const WINDOW_PROMPTS = 5;

/** The note the plugin leaves where it shortened an output (`plugins/claude-code/hooks/trim.ts`). */
const TRIM_NOTE = /\[TokenMind left out ([\d,]{1,15}) characters/g;
const CORRECTION = /\b(?:wrong|incorrect|not what i|that'?s not (?:it|right)|undo|revert|you broke|still (?:not|broken|failing)|galat|sahi nahi|nahi hua|kaam nahi)\b/i;
const READ_TOOLS = new Set(['Read', 'NotebookRead']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

type Step =
  | { t: 'req'; context: number }
  /** `read`: the file a successful read read (first time or again). */
  | { t: 'tool'; error: boolean; reRead: boolean; read: string | null }
  | { t: 'prompt'; correction: boolean }
  | { t: 'boundary'; at: string | null; trigger: string | null };

const zero = (): TokenCounts => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** The text a person typed, or null for tool results, notes the engine adds and command output. */
function promptText(content: unknown): string | null {
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.every((c) => obj(c)?.type === 'text')
          ? content.map((c) => String(obj(c)?.text ?? '')).join('\n')
          : null
        : null;
  if (!text || /^\s*<(?:command-name|command-message|local-command-stdout|local-command-caveat|system-reminder|bash-input|bash-stdout|task-notification)/.test(text)) return null;
  return text;
}

function percentile(sorted: number[], p: number): number | null {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]! : null;
}

export function analyzeTranscript(lines: Iterable<string>): SessionLedger {
  const usage = new Map<string, { u: Record<string, unknown>; model: string | null; side: boolean; at: string | null; firstAt: string | null }>();
  const steps: Step[] = [];
  const reqStep = new Map<string, Extract<Step, { t: 'req' }>>();
  const toolInput = new Map<string, { name: string; path: string | null }>();
  const lastRead = new Set<string>();
  let read = 0, unreadable = 0;
  const trimmed = { outputs: 0, charsLeftOut: 0 };
  let firstAt: string | null = null, lastAt: string | null = null;

  for (const line of lines) {
    if (!line.trim()) continue;
    read++;
    let o: Record<string, unknown> | null;
    try {
      o = obj(JSON.parse(line));
    } catch {
      unreadable++;
      continue;
    }
    if (!o) continue;
    const at = typeof o.timestamp === 'string' ? o.timestamp : null;
    if (at) {
      firstAt ??= at;
      lastAt = at;
    }
    const side = o.isSidechain === true;
    if (o.type === 'system' && o.subtype === 'compact_boundary') {
      if (!side) steps.push({ t: 'boundary', at, trigger: typeof obj(o.compactMetadata)?.trigger === 'string' ? String(obj(o.compactMetadata)!.trigger) : null });
      continue;
    }
    const m = obj(o.message);
    if (!m) continue;

    if (o.type === 'assistant') {
      const id = typeof m.id === 'string' ? m.id : null;
      const u = obj(m.usage);
      if (id && u) {
        usage.set(id, { u, model: typeof m.model === 'string' ? m.model : null, side, at, firstAt: usage.get(id)?.firstAt ?? at });
        if (!side) {
          const context = num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens);
          const known = reqStep.get(id);
          if (known) known.context = context;
          else {
            const s = { t: 'req' as const, context };
            reqStep.set(id, s);
            steps.push(s);
          }
        }
      }
      for (const c of Array.isArray(m.content) ? m.content : []) {
        const b = obj(c);
        if (b?.type !== 'tool_use' || typeof b.id !== 'string') continue;
        const input = obj(b.input);
        const p = typeof input?.file_path === 'string' ? input.file_path : typeof input?.notebook_path === 'string' ? input.notebook_path : null;
        toolInput.set(b.id, { name: String(b.name ?? ''), path: p });
      }
      continue;
    }

    if (o.type === 'user' && !side) {
      if (o.isMeta === true || o.isCompactSummary === true) continue;
      if (Array.isArray(m.content) && m.content.some((c) => obj(c)?.type === 'tool_result')) {
        for (const c of m.content) {
          const b = obj(c);
          if (b?.type !== 'tool_result') continue;
          const tool = toolInput.get(String(b.tool_use_id ?? ''));
          const error = b.is_error === true;
          const body = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((x) => String(obj(x)?.text ?? '')).join('\n') : '';
          for (const m of body.matchAll(TRIM_NOTE)) {
            trimmed.outputs++;
            trimmed.charsLeftOut += Number(m[1]!.replace(/,/g, ''));
          }
          let reRead = false;
          let readPath: string | null = null;
          if (tool && READ_TOOLS.has(tool.name) && tool.path && !error) {
            reRead = lastRead.has(tool.path);
            lastRead.add(tool.path);
            readPath = tool.path;
          } else if (tool && WRITE_TOOLS.has(tool.name) && tool.path && !error) {
            // A file Claude changed is read again for good reason.
            lastRead.delete(tool.path);
          }
          steps.push({ t: 'tool', error, reRead, read: readPath });
        }
        continue;
      }
      const text = promptText(m.content);
      if (text !== null) steps.push({ t: 'prompt', correction: CORRECTION.test(text) });
    }
  }

  // Tokens, once per message id.
  const tokens = zero(), subTokens = zero();
  const models: Record<string, number> = {};
  let requests = 0, subRequests = 0;
  for (const { u, model, side } of usage.values()) {
    const into = side ? subTokens : tokens;
    into.input += num(u.input_tokens);
    into.cacheWrite += num(u.cache_creation_input_tokens);
    into.cacheRead += num(u.cache_read_input_tokens);
    into.output += num(u.output_tokens);
    if (side) subRequests++;
    else requests++;
    if (model && model !== '<synthetic>') models[model] = (models[model] ?? 0) + 1;
  }

  // Cold starts: a main request sent after the cache's lifetime ran out, that wrote most of the context again.
  const coldStarts = { requests: 0, tokensRewritten: 0, idleMinutes: [] as number[] };
  let prevAt: number | null = null;
  let ttlMs: number | null = null;
  for (const { u, side, firstAt } of usage.values()) {
    if (side || !firstAt) continue;
    const t = Date.parse(firstAt);
    if (!Number.isFinite(t)) continue;
    const write = num(u.cache_creation_input_tokens);
    const context = num(u.input_tokens) + write + num(u.cache_read_input_tokens);
    if (prevAt !== null && ttlMs !== null && t - prevAt > ttlMs && context >= 50_000 && write >= context / 2) {
      coldStarts.requests++;
      coldStarts.tokensRewritten += write;
      coldStarts.idleMinutes.push(Math.round((t - prevAt) / 60_000));
    }
    const cc = obj(u.cache_creation);
    if (num(cc?.ephemeral_5m_input_tokens)) ttlMs = 300_000;
    else if (num(cc?.ephemeral_1h_input_tokens)) ttlMs = 3_600_000;
    prevAt = t;
  }

  const contexts = steps.flatMap((s) => (s.t === 'req' && s.context > 0 ? [s.context] : []));
  const sorted = [...contexts].sort((a, b) => a - b);

  // For each boundary: the files read before it, so a read of one after it is a read the context lost.
  const boundaries: BoundaryReport[] = [];
  const readSoFar = new Set<string>();
  steps.forEach((s, i) => {
    if (s.t === 'tool' && s.read) readSoFar.add(s.read);
    if (s.t !== 'boundary') return;
    const lastBefore = [...steps.slice(0, i)].reverse().find((x) => x.t === 'req') as Extract<Step, { t: 'req' }> | undefined;
    const firstAfter = steps.slice(i + 1).find((x) => x.t === 'req') as Extract<Step, { t: 'req' }> | undefined;
    const before = windowSignals(steps.slice(0, i).reverse());
    const afterSteps = steps.slice(i + 1);
    const after = windowSignals(afterSteps);
    const earlier = new Set(readSoFar);
    let tools = 0, earlierReReads = 0;
    for (const x of afterSteps) {
      if (x.t === 'boundary') break;
      if (x.t !== 'tool') continue;
      if (++tools > WINDOW_TOOLS) break;
      if (x.reRead && x.read && earlier.has(x.read)) earlierReReads++;
    }
    boundaries.push({ kind: 'compaction', at: s.at, trigger: s.trigger, contextBefore: lastBefore?.context ?? null, contextAfter: firstAfter?.context ?? null, before, after, reReadsOfEarlierFiles: earlierReReads });
  });

  const all: Signals = { toolCalls: 0, toolErrors: 0, reReads: 0, prompts: 0, corrections: 0 };
  for (const s of steps) {
    if (s.t === 'tool') {
      all.toolCalls++;
      if (s.error) all.toolErrors++;
      if (s.reRead) all.reReads++;
    } else if (s.t === 'prompt') {
      all.prompts++;
      if (s.correction) all.corrections++;
    }
  }

  return {
    requests,
    tokens,
    subagent: { requests: subRequests, tokens: subTokens },
    models,
    context: {
      first: contexts[0] ?? null,
      average: contexts.length ? Math.round(contexts.reduce((a, b) => a + b, 0) / contexts.length) : null,
      median: percentile(sorted, 0.5),
      p90: percentile(sorted, 0.9),
      max: sorted.length ? sorted[sorted.length - 1]! : null,
    },
    boundaries,
    signals: all,
    coldStarts,
    trimmed,
    lines: { read, unreadable },
    firstAt,
    lastAt,
  };
}

/** Signals over the steps given (nearest first), up to the next boundary: WINDOW_TOOLS tools, WINDOW_PROMPTS prompts. */
function windowSignals(steps: readonly Step[]): Signals {
  const s: Signals = { toolCalls: 0, toolErrors: 0, reReads: 0, prompts: 0, corrections: 0 };
  for (const x of steps) {
    if (x.t === 'boundary') break;
    if (x.t === 'tool' && s.toolCalls < WINDOW_TOOLS) {
      s.toolCalls++;
      if (x.error) s.toolErrors++;
      if (x.reRead) s.reReads++;
    } else if (x.t === 'prompt' && s.prompts < WINDOW_PROMPTS) {
      s.prompts++;
      if (x.correction) s.corrections++;
    }
  }
  return s;
}
