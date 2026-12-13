import { redactValue, sha256 } from '@tokenmind/core';

/** Hook fields that carry conversation or tool content. Stored only with transcript consent. */
const CONTENT_FIELDS = new Set(['prompt', 'last_assistant_message', 'tool_response', 'compact_summary', 'custom_instructions']);

/** tool_input keys kept as metadata (paths, patterns, short commands). Bodies such as file contents are never kept. */
// Task-list fields (TodoWrite, TaskCreate, TaskUpdate) are kept too: they are the agent's own short task titles, and the
// checkpoint builds completed and pending steps from them.
const TOOL_INPUT_KEEP = new Set(['file_path', 'path', 'pattern', 'glob', 'command', 'url', 'description', 'subagent_type', 'skill', 'query', 'offset', 'limit', 'todos', 'subject', 'status', 'taskId']);

// The desktop app's task list tool (`…__update_plan`): its intro line and step titles are the agent's own short plan
// text, kept like the task-list fields above. Only for that tool: `items` elsewhere can hold anything.
const PLAN_TOOL = /(^|__)update_plan$/;
const PLAN_INPUT_KEEP = new Set(['intro', 'items', 'advance', 'done', 'start']);

function omitted(value: unknown): { omitted: true; chars: number; sha256: string } {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return { omitted: true, chars: text.length, sha256: sha256(text) };
}

/**
 * Reduce a hook payload to what the activity log needs (§6, §14): metadata always, content only
 * with consent, everything redacted and truncated.
 */
export function sanitizeHookPayload(payload: Record<string, unknown>, opts: { storeContent: boolean }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (CONTENT_FIELDS.has(key)) {
      out[key] = opts.storeContent ? redactValue(value, { maxStringLength: 4000 }) : omitted(value);
    } else if (key === 'tool_input' && value && typeof value === 'object' && !Array.isArray(value)) {
      const kept: Record<string, unknown> = {};
      const plan = typeof payload.tool_name === 'string' && PLAN_TOOL.test(payload.tool_name);
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        kept[k] = TOOL_INPUT_KEEP.has(k) || (plan && PLAN_INPUT_KEEP.has(k)) ? redactValue(v, { maxStringLength: k === 'command' ? 500 : 1000 }) : omitted(v);
      }
      out[key] = kept;
    } else {
      out[key] = redactValue(value, { maxStringLength: 1000 });
    }
  }
  // A hash of the tool's answer, kept in both modes: it tells an unchanged re-read (same hash) from a read of a
  // file that changed in between, or of another part of it, without keeping the content.
  if ('tool_response' in payload) out.tool_response_sha256 = omitted(payload.tool_response).sha256;
  return out;
}
