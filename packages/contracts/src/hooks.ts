import { z } from 'zod';

/**
 * Hook input schemas. Only fields documented in docs/capabilities.md are named;
 * everything else is passed through untouched so newer Claude Code builds keep working.
 */
export const HOOK_EVENT_NAMES = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PreCompact',
  'PostCompact',
  'Stop',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
  'PreModelSwitch',
  'PostModelSwitch',
] as const;

export const HookEventNameSchema = z.enum(HOOK_EVENT_NAMES);
export type HookEventName = z.infer<typeof HookEventNameSchema>;

export const HookCommonInputSchema = z.looseObject({
  session_id: z.string().min(1),
  transcript_path: z.string().optional(),
  cwd: z.string().min(1),
  hook_event_name: z.string().min(1),
  permission_mode: z.string().optional(),
  prompt_id: z.string().optional(),
  agent_id: z.string().optional(),
  agent_type: z.string().optional(),
});
export type HookCommonInput = z.infer<typeof HookCommonInputSchema>;

export const SessionStartSourceSchema = z.enum(['startup', 'resume', 'clear', 'compact', 'fork']);
export type SessionStartSource = z.infer<typeof SessionStartSourceSchema>;

export const SessionStartInputSchema = HookCommonInputSchema.extend({
  hook_event_name: z.literal('SessionStart'),
  // Unknown future sources are accepted as strings and treated like `startup`.
  source: z.union([SessionStartSourceSchema, z.string()]).optional(),
  model: z.string().optional(),
  session_title: z.string().optional(),
});

export const SessionEndInputSchema = HookCommonInputSchema.extend({
  hook_event_name: z.literal('SessionEnd'),
  reason: z.string().optional(),
});

export const UserPromptSubmitInputSchema = HookCommonInputSchema.extend({
  hook_event_name: z.literal('UserPromptSubmit'),
  prompt: z.string().optional(),
});

export const PostToolUseInputSchema = HookCommonInputSchema.extend({
  hook_event_name: z.enum(['PostToolUse', 'PostToolUseFailure']),
  tool_name: z.string(),
  tool_input: z.unknown().optional(),
  tool_response: z.unknown().optional(),
  tool_use_id: z.string().optional(),
  duration_ms: z.number().optional(),
});

export const CompactInputSchema = HookCommonInputSchema.extend({
  hook_event_name: z.enum(['PreCompact', 'PostCompact']),
  trigger: z.string().optional(),
  custom_instructions: z.string().nullable().optional(),
  compact_summary: z.string().optional(),
});

export const StopInputSchema = HookCommonInputSchema.extend({
  hook_event_name: z.literal('Stop'),
  stop_hook_active: z.boolean().optional(),
});

/** Envelope the hook client sends to the daemon. */
export const HookEventEnvelopeSchema = z.object({
  /** Client-generated id; repeated delivery of the same envelope is ignored. */
  eventId: z.string().uuid(),
  source: z.literal('claude-code-hook'),
  hookEventName: z.string().min(1),
  /** ISO timestamp when the hook ran. */
  occurredAt: z.string().datetime(),
  /** Claude Code build that produced the event, when known. */
  claudeCodeVersion: z.string().optional(),
  payload: HookCommonInputSchema,
  /** The hook client that sent it, and how long it had been running (Node startup included) when it sent. */
  client: z
    .object({
      name: z.string().max(40),
      version: z.string().max(20),
      elapsedMs: z.number().min(0).max(600_000),
    })
    .optional(),
});
export type HookEventEnvelope = z.infer<typeof HookEventEnvelopeSchema>;
