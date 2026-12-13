import { TokenMindError } from '@tokenmind/core';

/** What a provider adapter can actually do. Unsupported operations throw, never simulate. */
export interface AdapterCapabilities {
  startSession: boolean;
  resumeSession: boolean;
  sendPrompt: boolean;
  observeEvents: boolean;
  interrupt: boolean;
  closeSession: boolean;
  setModel: boolean;
  usageReporting: boolean;
}

export type AdapterOperation = Exclude<keyof AdapterCapabilities, 'observeEvents' | 'usageReporting'>;

export class UnsupportedOperationError extends TokenMindError {
  readonly adapterId: string;
  readonly operation: AdapterOperation;

  constructor(adapterId: string, operation: AdapterOperation, why: string) {
    super('unsupported_operation', `${adapterId} does not support ${operation}: ${why}`, 501, { adapterId, operation });
    this.adapterId = adapterId;
    this.operation = operation;
  }
}

export interface StartSessionOptions {
  cwd: string;
  model?: string;
  /** Bounded continuation packet for a fresh successor session. */
  initialContext?: string;
}

export interface PromptUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

export interface PromptResult {
  output: string;
  usage: PromptUsage | null;
}

export interface AdapterEvent {
  providerSessionId: string;
  type: string;
  at: string;
  data: unknown;
}

export interface ProviderAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: AdapterCapabilities;
  startSession(opts: StartSessionOptions): Promise<{ providerSessionId: string }>;
  resumeSession(providerSessionId: string): Promise<void>;
  sendPrompt(providerSessionId: string, prompt: string): Promise<PromptResult>;
  setModel(providerSessionId: string, model: string): Promise<void>;
  interrupt(providerSessionId: string): Promise<void>;
  closeSession(providerSessionId: string): Promise<void>;
  onEvent(listener: (e: AdapterEvent) => void): () => void;
}

export function describeCapabilities(a: ProviderAdapter): { id: string; displayName: string; capabilities: AdapterCapabilities } {
  return { id: a.id, displayName: a.displayName, capabilities: { ...a.capabilities } };
}
