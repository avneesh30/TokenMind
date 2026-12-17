import type { DaemonClient } from '@tokenmind/core';
import type { FloorReport, FloorRow, SessionLedger } from '@tokenmind/metrics';
import { currentProject } from './project.ts';

type Out = (human: string, data: unknown) => void;
type Session = { id: string; sequence: number; state: string; startedAt: string };
type Answer = { sessionId: string } & ({ state: 'measured'; transcriptBytes: number; ledger: SessionLedger; notes: string[] } | { state: 'unknown'; reason: string });

/** 1,234 · 12.3k · 1.2M */
export function short(n: number | null): string {
  if (n === null) return 'unknown';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  return n.toLocaleString('en-US');
}

const rate = (part: number, all: number) => `${part}/${all}`;

export function ledgerText(title: string, l: SessionLedger, notes: readonly string[]): string {
  const t = l.tokens;
  const models = Object.entries(l.models).map(([m, n]) => `${m} ${n}`).join(', ') || 'none';
  const lines = [
    `${title} · token ledger (measured from the transcript, an undocumented source)`,
    `Requests: ${l.requests.toLocaleString('en-US')} main, ${l.subagent.requests.toLocaleString('en-US')} subagent · ${models}`,
    `Tokens (main): cache read ${short(t.cacheRead)} · cache write ${short(t.cacheWrite)} · output ${short(t.output)} · uncached input ${short(t.input)}`,
  ];
  if (l.subagent.requests) {
    const s = l.subagent.tokens;
    lines.push(`Tokens (subagents): cache read ${short(s.cacheRead)} · cache write ${short(s.cacheWrite)} · output ${short(s.output)} · uncached input ${short(s.input)}`);
  }
  const c = l.context;
  lines.push(`Context sent per request: first ${short(c.first)} · median ${short(c.median)} · p90 ${short(c.p90)} · max ${short(c.max)}`);
  lines.push(`Compactions: ${l.boundaries.length}`);
  for (const b of l.boundaries) {
    const when = b.at ? b.at.slice(5, 16).replace('T', ' ') : 'unknown';
    lines.push(
      `  ${when} ${b.trigger ?? ''}  ${short(b.contextBefore)} → ${short(b.contextAfter)} · after: ${b.reReadsOfEarlierFiles} earlier file(s) read again, failed tools ${rate(b.after.toolErrors, b.after.toolCalls)} (before ${rate(b.before.toolErrors, b.before.toolCalls)}), corrections ${rate(b.after.corrections, b.after.prompts)} (before ${rate(b.before.corrections, b.before.prompts)})`,
    );
  }
  const s = l.signals;
  const pct = s.toolCalls ? ` (${((100 * s.toolErrors) / s.toolCalls).toFixed(1)}%)` : '';
  lines.push(`Whole session: ${s.toolCalls.toLocaleString('en-US')} tool calls, ${s.toolErrors} failed${pct}, ${s.reReads} re-read(s), ${s.corrections} correction(s) in ${s.prompts} prompt(s)`);
  if (l.coldStarts?.requests) lines.push(`Cold starts after a break: ${l.coldStarts.requests} (idle ${l.coldStarts.idleMinutes.map((m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`)).join(', ')}) re-wrote ${short(l.coldStarts.tokensRewritten)} tokens to the cache, priced above cache reads`);
  if (l.trimmed?.outputs) lines.push(`Shortened by TokenMind: ${l.trimmed.outputs} long output(s), ~${short(Math.ceil(l.trimmed.charsLeftOut / 4))} tokens left out of the conversation (chars/4 estimate), each sent again with every later request until a compaction`);
  if (l.lines.unreadable) lines.push(`${l.lines.unreadable} transcript line(s) could not be read and were skipped.`);
  return [...lines, '', ...notes.map((n) => `· ${n}`)].join('\n');
}

export async function ledgerCmd(client: DaemonClient, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out('No attached TokenMind project contains this folder.', { project: null }), 1);
  const sessions = (await client.request<{ sessions: Session[] }>('GET', `/api/v1/sessions?projectId=${project.id}`)).body.sessions;
  const s = sessions.find((x) => x.state !== 'ENDED') ?? sessions[0];
  if (!s) return (out(`${project.displayName}: no session recorded yet.`, { project, session: null }), 0);
  const r = await client.request<Answer>('GET', `/api/v1/sessions/${s.id}/ledger?projectId=${project.id}`);
  if (!r.ok) return (console.error(`TokenMind: the service answered HTTP ${r.status}.`), 1);
  const title = `${project.displayName} · session #${s.sequence}`;
  if (r.body.state === 'unknown') return (out(`${title} · token ledger: unknown (${r.body.reason})`, { project, session: s, ...r.body }), 0);
  out(ledgerText(title, r.body.ledger, r.body.notes), { project, session: s, ...r.body });
  return 0;
}

type FloorAnswer = { projectId: string; reason: string | null; notes: string[] } & FloorReport;

const KIND_NAMES: Record<string, string> = { tools: 'tools', deferred_tools: 'tool names', mcp_instructions: 'instructions', skills: 'skills', agents: 'agents', system: 'prompt', instructions: 'files' };

function floorRow(r: FloorRow): string {
  const kinds = Object.entries(r.byKind)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
    .map(([k, v]) => `${KIND_NAMES[k] ?? k} ${short(v ?? 0)}`)
    .join(', ');
  const used = r.group === 'core' ? '' : r.uses ? `used ${r.uses}× in ${r.sessionsUsedIn} session(s)` : 'not used';
  return `  ${`~${short(r.tokens)}`.padStart(7)}  ${r.label}${used ? ` · ${used}` : ''} (${kinds})`;
}

export function floorText(title: string, f: FloorAnswer): string {
  if (f.state === 'unknown') return `${title} · fixed load: unknown (${f.reason ?? 'no data'})`;
  const yours = f.rows.filter((r) => r.group === 'yours');
  const unused = yours.filter((r) => r.uses === 0);
  const lines = [
    `${title} · fixed load per request (${f.method}, from ${f.sessionsRead} session transcript(s), an undocumented source)`,
    `Every request carries ~${short(f.totalTokens)} before the conversation${f.firstRequest ? `; Claude Code measured ${short(f.firstRequest)} for the newest session's first request` : ''}.`,
    '',
    `Added by you, not used in these sessions: ~${short(f.unusedTokens)} per request`,
    ...(unused.length ? unused.map(floorRow) : ['  none']),
  ];
  const used = yours.filter((r) => r.uses > 0);
  if (used.length) lines.push('', 'Added by you, used:', ...used.map(floorRow));
  const app = f.rows.filter((r) => r.group === 'app');
  if (app.length) lines.push('', `Claude app features: ~${short(app.reduce((n, r) => n + r.tokens, 0))}`, ...app.map(floorRow));
  lines.push('', 'Claude Code itself:', ...f.rows.filter((r) => r.group === 'core').map(floorRow));
  if (f.requests && f.unusedTokens) lines.push('', `Over the ${f.requests.toLocaleString('en-US')} requests read, the unused sources added ~${short(f.unusedTokens * f.requests)} tokens in all (estimated, mostly cache reads).`);
  return [...lines, '', ...f.notes.map((n) => `· ${n}`)].join('\n');
}

export async function floorCmd(client: DaemonClient, out: Out): Promise<number> {
  const project = await currentProject(client);
  if (!project) return (out('No attached TokenMind project contains this folder.', { project: null }), 1);
  const r = await client.request<FloorAnswer>('GET', `/api/v1/projects/${project.id}/floor`);
  if (!r.ok) return (console.error(`TokenMind: the service answered HTTP ${r.status}.`), 1);
  out(floorText(project.displayName, r.body), { project, ...r.body });
  return 0;
}
