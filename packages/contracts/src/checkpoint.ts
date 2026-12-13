import { z } from 'zod';

/** Checkpoint fields from master prompt §6. */
export const CheckpointSchema = z.object({
  schemaVersion: z.literal(1),
  projectId: z.string().min(1),
  logicalConversationId: z.string().min(1),
  physicalSessionId: z.string().min(1),
  taskId: z.string().nullable(),
  createdAt: z.string().datetime(),
  objective: z.string(),
  requirements: z.array(z.string()),
  completedSteps: z.array(z.string()),
  pendingSteps: z.array(z.string()),
  decisions: z.array(z.object({ decision: z.string(), rationale: z.string().optional(), uncertain: z.boolean().default(false) })),
  relevantFiles: z.array(z.object({ path: z.string(), note: z.string().optional() })),
  gitHead: z.string().nullable(),
  branch: z.string().nullable(),
  workingTreeSummary: z.string().nullable(),
  testResults: z.array(z.object({ command: z.string(), passed: z.boolean(), summary: z.string().optional() })),
  unresolvedErrors: z.array(z.string()),
  attachmentRefs: z.array(z.string()),
  provenance: z.array(z.object({ eventId: z.string(), kind: z.string() })),
  nextAction: z.string().nullable(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;
