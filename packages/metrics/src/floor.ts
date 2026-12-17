/**
 * The fixed load of a session: what Claude Code sends with every request before any conversation
 * (system prompt, tool definitions, deferred tool names, MCP server instructions, skill and agent
 * listings, CLAUDE.md files), split by where it comes from, and which of those sources the work used.
 *
 * Read from the transcript records Claude Code writes (`api-request-shape`, `deferred_tools_delta`,
 * `mcp_instructions_delta`, `skill_listing`, `agent_listing_delta`, `instructions`). They are not a
 * documented format: when a transcript has none of them, the load is unknown, never guessed.
 * Sizes are chars/4 estimates. Only names and sizes leave this module, never content.
 */

export const FLOOR_ESTIMATE_METHOD = 'chars/4 estimate';

export type FloorKind = 'system' | 'tools' | 'deferred_tools' | 'mcp_instructions' | 'skills' | 'agents' | 'instructions';

/** `claude-code` (built in), `claude-md`, `mcp:<server>`, `plugin:<name>` or `skills:standalone`. */
export type FloorSource = string;

export type FloorPart = { source: FloorSource; kind: FloorKind; chars: number; tokens: number; items: number };

export type SessionFloor = {
  /** Null when the transcript holds none of the records the load is read from. */
  parts: FloorPart[] | null;
  /** Calls, skill runs, agent runs and slash commands, by source. */
  uses: Record<FloorSource, number>;
  /** Main-conversation requests: each one carried the load. */
  requests: number;
  /** Display names Claude Code gave connectors that are known by an id. */
  labels: Record<string, string>;
  lastAt: string | null;
  /** Context Claude Code reported for the session's first request: the whole load, measured. */
  firstRequest: number | null;
};

const tokens = (chars: number) => Math.ceil(chars / 4);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const safe = (s: string) => s.replace(/[^\w:.@/-]/g, '').slice(0, 80);

/** `mcp__server__tool` → `mcp:server`; anything else is built in. */
export function toolSource(name: string): FloorSource {
  const m = /^mcp__(.+?)__/.exec(name);
  return m ? `mcp:${safe(m[1]!)}` : 'claude-code';
}

/** `plugin:skill` → `plugin:plugin`; a bare name is a standalone skill. */
export function skillSource(name: string): FloorSource {
  const i = name.indexOf(':');
  return i > 0 ? `plugin:${safe(name.slice(0, i))}` : 'skills:standalone';
}

function agentSource(type: string): FloorSource {
  const i = type.indexOf(':');
  return i > 0 ? `plugin:${safe(type.slice(0, i))}` : 'claude-code';
}

const CONNECTOR_NAME = /This connector is named "([^"\n]{1,60})"/;

export function analyzeFloor(lines: Iterable<string>): SessionFloor {
  let shape: { system: number; tools: Array<{ name: string; chars: number }> } | null = null;
  let deferred = new Map<string, number>();
  let mcp = new Map<string, number>();
  let agents = new Map<string, number>();
  let skills = new Map<string, number>();
  let instructions = 0;
  let instructionFiles = 0;
  let seen = false;
  const uses: Record<string, number> = {};
  const labels: Record<string, string> = {};
  const messages = new Set<string>();
  let lastAt: string | null = null;
  let firstRequest: number | null = null;
  const use = (s: FloorSource) => (uses[s] = (uses[s] ?? 0) + 1);

  for (const line of lines) {
    if (!line.trim()) continue;
    let o: Record<string, unknown> | null;
    try {
      o = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (!o) continue;
    if (typeof o.timestamp === 'string') lastAt = o.timestamp;
    if (o.isSidechain === true) continue;

    if (o.type === 'system' && o.subtype === 'compact_boundary') {
      // Claude Code lists everything again after a compaction: start the listings over.
      deferred = new Map();
      mcp = new Map();
      agents = new Map();
      skills = new Map();
      instructions = 0;
      instructionFiles = 0;
      continue;
    }

    if (o.type === 'api-request-shape') {
      const s = obj(o.shape);
      if (s && Array.isArray(s.tools)) {
        seen = true;
        shape = {
          system: Array.isArray(s.system) ? s.system.reduce((n: number, x) => n + JSON.stringify(x).length, 0) : 0,
          tools: s.tools.map((t) => ({ name: String(obj(t)?.name ?? ''), chars: JSON.stringify(t).length })),
        };
      }
      continue;
    }

    const a = o.type === 'attachment' ? obj(o.attachment) : null;
    if (a) {
      if (a.type === 'deferred_tools_delta') {
        seen = true;
        const names = strs(a.addedNames);
        const added = strs(a.addedLines);
        names.forEach((n, i) => deferred.set(n, (added[i] ?? n).length + 1));
        for (const n of strs(a.removedNames)) deferred.delete(n);
      } else if (a.type === 'mcp_instructions_delta') {
        seen = true;
        const names = strs(a.addedNames);
        const blocks = strs(a.addedBlocks);
        names.forEach((n, i) => {
          const b = blocks[i] ?? '';
          mcp.set(n, b.length);
          const label = CONNECTOR_NAME.exec(b)?.[1];
          if (label && /^[0-9a-f-]{20,}$/i.test(n)) labels[n] = label.replace(/[^\w .()&+-]/g, '').trim();
        });
        for (const n of strs(a.removedNames)) mcp.delete(n);
      } else if (a.type === 'agent_listing_delta') {
        seen = true;
        const types = strs(a.addedTypes);
        const added = strs(a.addedLines);
        types.forEach((t, i) => agents.set(t, (added[i] ?? t).length + 1));
        for (const t of strs(a.removedTypes)) agents.delete(t);
      } else if (a.type === 'skill_listing' && typeof a.content === 'string') {
        seen = true;
        if (a.isInitial === true) skills = new Map();
        for (const entry of a.content.split(/\n(?=- )/)) {
          const name = /^- ([^\s:]+(?::[^\s:]+)?):/.exec(entry)?.[1];
          if (name) skills.set(name, entry.length + 1);
        }
      } else if (a.type === 'instructions' && Array.isArray(a.files)) {
        seen = true;
        instructions = 0;
        instructionFiles = 0;
        for (const f of a.files) {
          const c = obj(f)?.content;
          if (typeof c === 'string') {
            instructions += c.length;
            instructionFiles++;
          }
        }
      }
      continue;
    }

    const m = obj(o.message);
    if (!m) continue;
    if (o.type === 'assistant') {
      const u = obj(m.usage);
      if (typeof m.id === 'string' && u) {
        messages.add(m.id);
        const n = (x: unknown) => (typeof x === 'number' && x > 0 ? x : 0);
        if (firstRequest === null) firstRequest = n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens) || null;
      }
      for (const c of Array.isArray(m.content) ? m.content : []) {
        const b = obj(c);
        if (b?.type !== 'tool_use') continue;
        const name = String(b.name ?? '');
        const input = obj(b.input);
        if (name === 'Skill' && typeof input?.skill === 'string') use(skillSource(input.skill));
        else if ((name === 'Agent' || name === 'Task') && typeof input?.subagent_type === 'string') use(agentSource(input.subagent_type));
        else use(toolSource(name));
      }
    } else if (o.type === 'user' && typeof m.content === 'string') {
      // A slash command the person ran: `<command-name>/plugin:cmd</command-name>`.
      const cmd = /<command-name>\/?([^<\s]{1,120})<\/command-name>/.exec(m.content)?.[1];
      if (cmd) use(cmd.includes(':') ? skillSource(cmd) : 'claude-code');
    }
  }

  if (!seen) return { parts: null, uses, requests: messages.size, labels, lastAt, firstRequest };

  const parts: FloorPart[] = [];
  const add = (source: FloorSource, kind: FloorKind, chars: number, items = 1) => {
    if (chars <= 0) return;
    const p = parts.find((x) => x.source === source && x.kind === kind);
    if (p) {
      p.chars += chars;
      p.items += items;
      p.tokens = tokens(p.chars);
    } else parts.push({ source, kind, chars, tokens: tokens(chars), items });
  };
  if (shape) {
    add('claude-code', 'system', shape.system);
    for (const t of shape.tools) add(toolSource(t.name), 'tools', t.chars);
  }
  for (const [n, chars] of deferred) add(toolSource(n), 'deferred_tools', chars);
  // Instructions name a plugin's server `plugin:p:s`; its tools are `mcp__plugin_p_s__…`.
  for (const [n, chars] of mcp) add(`mcp:${safe(n.replace(/:/g, '_'))}`, 'mcp_instructions', chars);
  for (const [t, chars] of agents) add(agentSource(t), 'agents', chars);
  for (const [s, chars] of skills) add(skillSource(s), 'skills', chars);
  add('claude-md', 'instructions', instructions, instructionFiles);
  return { parts, uses, requests: messages.size, labels, lastAt, firstRequest };
}

export type FloorRow = {
  source: FloorSource;
  label: string;
  /** Estimated tokens this source adds to every request, by kind. */
  tokens: number;
  byKind: Partial<Record<FloorKind, number>>;
  /** Uses over the sessions read, and in how many of them. */
  uses: number;
  sessionsUsedIn: number;
  /**
   * `core`: Claude Code itself and your CLAUDE.md files. `app`: servers the Claude desktop app adds
   * for its own features. `yours`: the connectors, MCP servers and plugins you added, which you can
   * switch off.
   */
  group: FloorGroup;
};

export type FloorGroup = 'core' | 'app' | 'yours';

/** MCP servers the Claude desktop app adds for its own panes and session tools. */
const APP_SERVERS = /^mcp:(?:ccd_\w+|Claude_Browser|terminal|visualize|claude-code-remote|mcp-registry|scheduled-tasks)$/;

export function floorGroup(source: FloorSource): FloorGroup {
  if (source === 'claude-code' || source === 'claude-md') return 'core';
  return APP_SERVERS.test(source) ? 'app' : 'yours';
}

export type FloorReport = {
  state: 'measured' | 'unknown';
  method: typeof FLOOR_ESTIMATE_METHOD;
  sessionsRead: number;
  /** The session the load is taken from: the newest one that recorded it. */
  loadFrom: string | null;
  totalTokens: number;
  rows: FloorRow[];
  /** Estimated tokens per request from sources no session read here used. */
  unusedTokens: number;
  /** Main-conversation requests over the sessions read. */
  requests: number;
  /** What Claude Code reported for the newest session's first request, for comparison. */
  firstRequest: number | null;
};

/** Sessions newest first. Uses add up over all of them; the load is the newest one's. */
export function floorReport(sessions: ReadonlyArray<SessionFloor>): FloorReport {
  const newest = sessions.find((s) => s.parts !== null) ?? null;
  const labels: Record<string, string> = {};
  for (const s of [...sessions].reverse()) Object.assign(labels, s.labels);
  const requests = sessions.reduce((n, s) => n + s.requests, 0);
  if (!newest) return { state: 'unknown', method: FLOOR_ESTIMATE_METHOD, sessionsRead: sessions.length, loadFrom: null, totalTokens: 0, rows: [], unusedTokens: 0, requests, firstRequest: null };
  const rows = new Map<string, FloorRow>();
  const label = (source: string) => {
    const [kind, ...rest] = source.split(':');
    const name = rest.join(':');
    if (source === 'claude-code') return 'Claude Code (built in)';
    if (source === 'claude-md') return 'CLAUDE.md files';
    if (source === 'skills:standalone') return 'Skills without a plugin';
    const nice = labels[name] ?? name;
    if (kind !== 'mcp') return `Plugin ${nice}`;
    // A plugin's server is named `plugin_<plugin>_<server>`.
    const fromPlugin = /^plugin_([^_]+)_(.+)$/.exec(name);
    return fromPlugin ? `MCP server ${fromPlugin[2]} (plugin ${fromPlugin[1]})` : `MCP server ${nice}`;
  };
  // A connector's skills come as `plugin:<id>`: show them with its server.
  const servers = new Set(newest.parts!.filter((p) => p.source.startsWith('mcp:')).map((p) => p.source.slice(4)));
  const merged = (source: string) => (source.startsWith('plugin:') && servers.has(source.slice(7)) ? `mcp:${source.slice(7)}` : source);
  for (const p of newest.parts!) {
    const source = merged(p.source);
    const r = rows.get(source) ?? { source, label: label(source), tokens: 0, byKind: {}, uses: 0, sessionsUsedIn: 0, group: floorGroup(source) };
    r.tokens += p.tokens;
    r.byKind[p.kind] = (r.byKind[p.kind] ?? 0) + p.tokens;
    rows.set(source, r);
  }
  for (const s of sessions) {
    const used = new Map<string, number>();
    for (const [source, n] of Object.entries(s.uses)) used.set(merged(source), (used.get(merged(source)) ?? 0) + n);
    for (const [source, n] of used) {
      const r = rows.get(source);
      if (!r) continue;
      r.uses += n;
      r.sessionsUsedIn++;
    }
  }
  const order: Record<FloorGroup, number> = { yours: 0, app: 1, core: 2 };
  const list = [...rows.values()].sort((a, b) => order[a.group] - order[b.group] || b.tokens - a.tokens);
  return {
    state: 'measured',
    method: FLOOR_ESTIMATE_METHOD,
    sessionsRead: sessions.length,
    loadFrom: newest.lastAt,
    totalTokens: list.reduce((n, r) => n + r.tokens, 0),
    rows: list,
    unusedTokens: list.filter((r) => r.group === 'yours' && r.uses === 0).reduce((n, r) => n + r.tokens, 0),
    requests,
    firstRequest: newest.firstRequest,
  };
}
