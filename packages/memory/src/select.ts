import { estimateTokens } from '@tokenmind/core';
import type { MemoryCategory, MemoryRecord } from '@tokenmind/storage';

/**
 * Memory selection for a packet (master prompt §6, §9), with no model call:
 * project isolation (the caller's query is per project) → FTS5 rank → freshness, confidence
 * and category scoring → de-duplication → token budget packing.
 */

export interface Candidate {
  record: MemoryRecord;
  /** BM25 rank from FTS5 when the record matched the query (lower is better), else null. */
  ftsRank: number | null;
}

export interface Selected {
  record: MemoryRecord;
  line: string;
  tokens: number;
  score: number;
}

export interface Selection {
  included: Selected[];
  /** Records left out, and why. */
  skipped: Array<{ id: string; reason: 'duplicate' | 'already_injected' | 'over_budget' }>;
  tokens: number;
}

const CATEGORY_WEIGHT: Record<MemoryCategory, number> = {
  convention: 3,
  decision: 2.5,
  architecture: 2.5,
  error_solution: 2,
  project_fact: 2,
  checkpoint: 1,
  conversation: 0.5,
};

const HALF_LIFE_DAYS = 30;
const BODY_CHARS = 280;

export function scoreCandidate(c: Candidate, now: Date): number {
  const r = c.record;
  const ageDays = Math.max(0, (now.getTime() - Date.parse(r.updatedAt)) / 86_400_000);
  const freshness = Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  const match = c.ftsRank === null ? 0 : 2 + Math.min(3, Math.abs(c.ftsRank));
  return (CATEGORY_WEIGHT[r.category] + match + 2 * freshness) * r.confidence + (r.pinned ? 10 : 0);
}

/** One packet line: category, summary, a short body, and the date it was last updated. */
export function memoryLine(r: MemoryRecord): string {
  const body = r.body.trim().replace(/\s+/g, ' ');
  const short = body.length > BODY_CHARS ? `${body.slice(0, BODY_CHARS - 1)}…` : body;
  const pin = r.pinned ? ', pinned' : '';
  return `- [${r.category.replace('_', ' ')}${pin}] ${r.summary.trim().replace(/\s+/g, ' ')}${short ? ` — ${short}` : ''} (${r.updatedAt.slice(0, 10)})`;
}

export function normalizeSummary(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function selectMemory(candidates: Candidate[], opts: { budgetTokens: number; exclude?: ReadonlySet<string>; now?: Date }): Selection {
  const now = opts.now ?? new Date();
  const skipped: Selection['skipped'] = [];
  const byId = new Map<string, Candidate>();
  for (const c of candidates) {
    const prev = byId.get(c.record.id);
    if (!prev || (prev.ftsRank === null && c.ftsRank !== null)) byId.set(c.record.id, c);
  }
  const ranked = [...byId.values()]
    .filter((c) => c.record.status === 'active')
    .map((c) => ({ c, score: scoreCandidate(c, now) }))
    .sort((a, b) => b.score - a.score || b.c.record.updatedAt.localeCompare(a.c.record.updatedAt));

  const seen = new Set<string>();
  const included: Selected[] = [];
  let tokens = 0;
  for (const { c, score } of ranked) {
    const r = c.record;
    if (opts.exclude?.has(r.id)) {
      skipped.push({ id: r.id, reason: 'already_injected' });
      continue;
    }
    const key = normalizeSummary(r.summary);
    if (seen.has(key)) {
      skipped.push({ id: r.id, reason: 'duplicate' });
      continue;
    }
    const line = memoryLine(r);
    const t = estimateTokens(`${line}\n`);
    if (tokens + t > opts.budgetTokens) {
      skipped.push({ id: r.id, reason: 'over_budget' });
      continue;
    }
    seen.add(key);
    included.push({ record: r, line, tokens: t, score });
    tokens += t;
  }
  return { included, skipped, tokens };
}
