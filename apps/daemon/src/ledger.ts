import { readFile, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeFloor, analyzeTranscript, floorReport, type FloorReport, type SessionFloor, type SessionLedger } from '@tokenmind/metrics';
import type { Store } from '@tokenmind/storage';

/** Where Claude Code keeps transcripts; nothing outside it is read. */
export function claudeProjectsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'projects');
}

/** Larger transcripts are not read at once. */
const MAX_TRANSCRIPT_BYTES = 512 * 1024 * 1024;

export type LedgerAnswer =
  | { state: 'measured'; transcriptBytes: number; ledger: SessionLedger; notes: string[] }
  | { state: 'unknown'; reason: string };

const NOTES = [
  'Read from the session transcript, which Claude Code documents as internal and subject to change (an undocumented source).',
  'Usage is counted once per API message, as Claude Code wrote it to the transcript.',
  'Context is the input side of each request: the whole conversation, sent again every time; most of it is read from the prompt cache.',
  'Re-reads count Read calls only. A file read with cat, sed or grep in Bash is not counted.',
  'Corrections are estimated from words in your prompts ("wrong", "undo", "galat"). They are a signal, not a score.',
];

type Read = { size: number; mtimeMs: number; ledger: SessionLedger; floor: SessionFloor };
const cache = new Map<string, Read>();

/** Both analyses of one transcript, read once and kept while its size and mtime stay the same. */
async function analyze(file: string): Promise<Read | { tooBig: number }> {
  const st = await stat(file);
  if (st.size > MAX_TRANSCRIPT_BYTES) return { tooBig: st.size };
  const hit = cache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;
  const lines = (await readFile(file, 'utf8')).split('\n');
  const read = { size: st.size, mtimeMs: st.mtimeMs, ledger: analyzeTranscript(lines), floor: analyzeFloor(lines) };
  cache.delete(file);
  cache.set(file, read);
  if (cache.size > 40) cache.delete(cache.keys().next().value!);
  return read;
}

/** The transcript path Claude Code gave the session's hooks, if it lies inside its projects folder. */
async function transcriptOf(store: Store, projectId: string, sessionId: string, root: string): Promise<string | null> {
  const events = store.events.listLatest({ projectId, sessionId, limit: 50 });
  for (const e of events) {
    const p = (e.payload as { transcript_path?: unknown } | null)?.transcript_path;
    if (typeof p !== 'string' || !p.endsWith('.jsonl')) continue;
    try {
      const real = await realpath(p);
      const base = await realpath(root);
      if (real.startsWith(base + path.sep)) return real;
    } catch {
      // gone or unreadable: try an older event
    }
  }
  return null;
}

export async function sessionLedger(store: Store, projectId: string, sessionId: string, env: NodeJS.ProcessEnv = process.env): Promise<LedgerAnswer> {
  store.sessions.get(projectId, sessionId);
  const file = await transcriptOf(store, projectId, sessionId, claudeProjectsDir(env));
  if (!file) return { state: 'unknown', reason: "Claude Code has not told TokenMind where this session's transcript is, or it is no longer there." };
  const r = await analyze(file);
  if ('tooBig' in r) return { state: 'unknown', reason: `The transcript is ${Math.round(r.tooBig / 1048576)} MiB, more than TokenMind reads at once.` };
  return { state: 'measured', transcriptBytes: r.size, ledger: r.ledger, notes: NOTES };
}

export type FloorAnswer = FloorReport & { reason: string | null; notes: string[] };

const FLOOR_NOTES = [
  'Read from session transcripts, which Claude Code documents as internal and subject to change (an undocumented source).',
  'The load is what Claude Code sends with every request before the conversation: its own prompt and tools, then each connector, MCP server and plugin you added.',
  'Sizes are chars/4 estimates of what the transcript recorded; the first request\'s measured context is shown for comparison.',
  'Used counts tool calls, skill and agent runs, and slash commands in the sessions read. Unused there does not mean unused elsewhere.',
  'TokenMind changes nothing. Switch a source off in Claude Code (/mcp, /plugin) or the desktop app\'s Connectors settings, for this project only if you can.',
];

/** The fixed load of a project's newest session, and which sources its recent sessions used. */
export async function projectFloor(store: Store, projectId: string, limit = 20, env: NodeJS.ProcessEnv = process.env): Promise<FloorAnswer> {
  const root = claudeProjectsDir(env);
  const floors: SessionFloor[] = [];
  for (const s of store.sessions.listByProject(projectId, limit)) {
    const file = await transcriptOf(store, projectId, s.id, root);
    if (!file) continue;
    const r = await analyze(file).catch(() => null);
    if (r && !('tooBig' in r)) floors.push(r.floor);
  }
  floors.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
  const report = floorReport(floors);
  const reason =
    report.state === 'measured'
      ? null
      : floors.length
        ? "This Claude Code version did not record the load in its transcripts, so it is unknown."
        : "No transcript of this project's sessions was found in Claude Code's projects folder.";
  return { ...report, reason, notes: FLOOR_NOTES };
}
