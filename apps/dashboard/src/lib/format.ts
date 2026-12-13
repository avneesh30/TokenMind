export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

export function time(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function shortId(id: string | null | undefined): string {
  if (!id) return '—';
  const raw = id.includes('_') ? id.split('_')[1]! : id;
  return raw.slice(0, 8);
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** One-line summary of a stored event for lists. Only uses fields the daemon kept. */
export function eventSummary(e: { type: string; hookEventName: string | null; payload: Record<string, unknown> }): string {
  const p = e.payload;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  if (e.type !== 'hook') {
    if (e.type === 'project_attached') return `Project attached: ${str(p.rootPath) ?? ''}`;
    if (e.type === 'session_registered') return `Session registered (${str(p.startSource) ?? 'unknown source'})`;
    if (e.type === 'session_ended') return `Session ended${str(p.reason) ? `: ${str(p.reason)}` : ''}`;
    if (e.type === 'session_resumed') return 'Session resumed';
    return label(e.type);
  }
  switch (e.hookEventName) {
    case 'SessionStart':
      return `Session start · ${str(p.source) ?? 'startup'}${str(p.model) ? ` · ${str(p.model)}` : ''}`;
    case 'SessionEnd':
      return `Session end · ${str(p.reason) ?? 'unknown reason'}`;
    case 'UserPromptSubmit': {
      const prompt = p.prompt as { omitted?: boolean; chars?: number } | string | undefined;
      if (typeof prompt === 'string') return `Prompt · ${prompt.length} chars`;
      return `Prompt · ${prompt?.chars ?? '?'} chars (content not stored)`;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      const input = (p.tool_input ?? {}) as Record<string, unknown>;
      const target = str(input.file_path) ?? str(input.path) ?? str(input.pattern) ?? str(input.command) ?? '';
      return `${e.hookEventName === 'PostToolUseFailure' ? 'Tool failed' : 'Tool'} · ${str(p.tool_name) ?? '?'}${target ? ` · ${target.slice(0, 80)}` : ''}`;
    }
    case 'PreCompact':
    case 'PostCompact':
      return `${e.hookEventName} · ${str(p.trigger) ?? ''}`;
    default:
      return e.hookEventName ?? 'Hook event';
  }
}
