import { z } from 'zod';
import { ModeSchema, SessionStateSchema } from './states.ts';

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    correlationId: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  rootPath: z.string(),
  isGit: z.boolean(),
  gitCommonDir: z.string().nullable(),
  repoFingerprint: z.string().nullable(),
  status: z.enum(['attached', 'detached']),
  createdAt: z.string(),
  lastActivityAt: z.string().nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const AttachProjectRequestSchema = z.object({
  path: z.string().min(1),
  displayName: z.string().min(1).max(200).optional(),
});

export const PatchProjectRequestSchema = z
  .object({
    displayName: z.string().min(1).max(200).optional(),
    status: z.enum(['attached', 'detached']).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

export const LogicalConversationSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  status: z.enum(['open', 'closed']),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LogicalConversation = z.infer<typeof LogicalConversationSchema>;

export const CreateConversationRequestSchema = z.object({
  projectId: z.string().min(1),
  title: z.string().min(1).max(200),
});

export const PhysicalSessionSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  logicalConversationId: z.string(),
  providerSessionId: z.string(),
  provider: z.string(),
  mode: ModeSchema,
  state: SessionStateSchema,
  sequence: z.number().int(),
  parentSessionId: z.string().nullable(),
  model: z.string().nullable(),
  branch: z.string().nullable(),
  startSource: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  endReason: z.string().nullable(),
  lastEventAt: z.string().nullable(),
  eventCount: z.number().int(),
});
export type PhysicalSession = z.infer<typeof PhysicalSessionSchema>;

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  service: z.literal('tokenmind-daemon'),
  version: z.string(),
  startedAt: z.string(),
  uptimeMs: z.number(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
