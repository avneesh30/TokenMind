import { z } from 'zod';

export const RoutingStrategySchema = z.enum(['manual', 'balanced', 'economy', 'quality']);
export const ModelTierSchema = z.enum(['light', 'standard', 'strong']);

export const NEVER_DOWNGRADE_DEFAULT = [
  'authentication',
  'authorization',
  'security',
  'cryptography',
  'payments',
  'database migrations',
  'data deletion',
  'concurrency',
  'production configuration',
] as const;

/** Defaults follow master prompt §5, §9 and §11. All values are configurable. */
export const SettingsSchema = z
  .object({
    autoHandoff: z.boolean().default(false),
    /** At the handoff threshold the plugin compacts the conversation itself, between turns; the task is restored after. */
    autoCompact: z.boolean().default(false),
    prepareThreshold: z.number().int().min(1).max(99).default(70),
    handoffThreshold: z.number().int().min(2).max(100).default(80),
    hysteresisPercent: z.number().int().min(0).max(30).default(5),
    cooldownMinutes: z.number().int().min(0).max(24 * 60).default(15),
    minPromptsBetweenRotations: z.number().int().min(0).max(1000).default(3),
    maxRotationsPerTask: z.number().int().min(0).max(100).default(3),
    budgets: z
      .object({
        startupMemoryTokens: z.number().int().min(0).max(20_000).default(1500),
        continuationPacketTokens: z.number().int().min(0).max(20_000).default(3000),
        checkpointSummaryTokens: z.number().int().min(0).max(20_000).default(1000),
        sessionInjectionCapTokens: z.number().int().min(0).max(50_000).default(4000),
        perPromptInjectionEnabled: z.boolean().default(false),
        perPromptInjectionTokens: z.number().int().min(0).max(5000).default(500),
      })
      .prefault({}),
    routing: z
      .object({
        strategy: RoutingStrategySchema.default('manual'),
        midSessionSwitchMaxPercent: z.number().int().min(0).max(100).default(20),
        midSessionSwitchMaxTokens: z.number().int().min(0).default(30_000),
        maxEscalationsPerTask: z.number().int().min(0).max(5).default(1),
        /** Task categories never routed to the light tier (§11). Shortening this list needs a warning in the UI. */
        neverDowngrade: z.array(z.string().min(1).max(60)).max(50).default([...NEVER_DOWNGRADE_DEFAULT]),
        agentTiers: z
          .object({
            'tm-light': ModelTierSchema.default('light'),
            'tm-standard': ModelTierSchema.default('standard'),
            'tm-strong': ModelTierSchema.default('strong'),
          })
          .prefault({}),
      })
      .prefault({}),
    memory: z
      .object({
        /** Add a bounded packet of this project's stored memory at session start (enters model context). */
        startupInjection: z.boolean().default(true),
        /** After Claude Code compacts (auto or /compact), give the session its task back: a bounded summary from its events. */
        compactionRestore: z.boolean().default(true),
        transcriptIndexing: z.boolean().default(false),
        attachmentIndexing: z.boolean().default(false),
        retentionDays: z.number().int().min(1).max(3650).default(180),
      })
      .prefault({}),
    /** Long command output: above the threshold the model reads the first and last lines, and the whole output is saved to a file it can read. */
    toolOutput: z
      .object({
        enabled: z.boolean().default(false),
        thresholdChars: z.number().int().min(2000).max(30_000).default(8000),
        headChars: z.number().int().min(200).max(10_000).default(2500),
        tailChars: z.number().int().min(200).max(10_000).default(2500),
      })
      .prefault({}),
    /** Secret Shield (ADR 0011): hide credentials and personal, financial and health data from the model. */
    shield: z
      .object({
        enabled: z.boolean().default(true),
        categories: z
          .object({ secret: z.boolean().default(true), pii: z.boolean().default(true), pfi: z.boolean().default(true), phi: z.boolean().default(true) })
          .prefault({}),
        /** When a check fails: `block` refuses the prompt (nothing unchecked is sent), `allow` sends it unmasked. */
        /** In what you type or paste: random-looking tokens with no label, and credential blocks (user, server, password). */
        pastedRules: z.boolean().default(true),
        onError: z.enum(['block', 'allow']).default('block'),
        /** The person's own patterns (JavaScript regular expressions), each hidden as a secret. */
        customPatterns: z
          .array(z.object({ name: z.string().min(1).max(40), pattern: z.string().min(1).max(500) }))
          .max(50)
          .default([]),
      })
      .prefault({}),
    exclusions: z.array(z.string()).default(['.env', '.env.*', '**/*.pem', '**/*.key', 'node_modules/**']),
    theme: z.enum(['system', 'dark', 'light']).default('system'),
    /** One user-only line at session start (never enters model context). */
    startupMessage: z.boolean().default(true),
  })
  .refine((s) => s.prepareThreshold < s.handoffThreshold, {
    message: 'prepareThreshold must be lower than handoffThreshold',
    path: ['prepareThreshold'],
  });

export type Settings = z.infer<typeof SettingsSchema>;

/** A partial override as stored per project or sent in PATCH requests. */
export type SettingsPatch = {
  [K in keyof Settings]?: Settings[K] extends Record<string, unknown> ? Partial<Settings[K]> : Settings[K];
};

export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});
