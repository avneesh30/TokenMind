import { z } from 'zod';

/** WebSocket event envelope from master prompt §13. */
export const WsEventSchema = z.object({
  eventId: z.string(),
  cursor: z.number().int(),
  type: z.string(),
  projectId: z.string().nullable(),
  sessionId: z.string().nullable(),
  timestamp: z.string(),
  payload: z.unknown(),
});
export type WsEvent = z.infer<typeof WsEventSchema>;
