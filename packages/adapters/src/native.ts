import type { AdapterCapabilities, AdapterEvent, AdapterOperation, PromptResult, ProviderAdapter } from './adapter.ts';
import { UnsupportedOperationError } from './adapter.ts';

const WHY: Record<AdapterOperation, string> = {
  startSession: 'hooks cannot start a session; the user starts or clears sessions in Claude Code',
  resumeSession: 'hooks cannot resume a session; the user resumes it in Claude Code',
  sendPrompt: 'native mode observes the user’s session and never sends prompts',
  setModel: 'hooks cannot change the model; TokenMind can only suggest /model',
  interrupt: 'hooks cannot interrupt the running session',
  closeSession: 'hooks cannot close the session',
};

/**
 * Native observer mode for Claude Code (docs/capabilities.md §4): events arrive through plugin
 * hooks posted to the daemon; every control operation is unsupported by design.
 */
export class NativeClaudeCodeAdapter implements ProviderAdapter {
  readonly id = 'claude-code-native';
  readonly displayName = 'Claude Code (native observer)';
  readonly capabilities: AdapterCapabilities = {
    startSession: false,
    resumeSession: false,
    sendPrompt: false,
    observeEvents: true,
    interrupt: false,
    closeSession: false,
    setModel: false,
    usageReporting: false,
  };
  private readonly listeners = new Set<(e: AdapterEvent) => void>();

  private unsupported(op: AdapterOperation): never {
    throw new UnsupportedOperationError(this.id, op, WHY[op]);
  }

  async startSession(): Promise<{ providerSessionId: string }> {
    return this.unsupported('startSession');
  }
  async resumeSession(): Promise<void> {
    return this.unsupported('resumeSession');
  }
  async sendPrompt(): Promise<PromptResult> {
    return this.unsupported('sendPrompt');
  }
  async setModel(): Promise<void> {
    return this.unsupported('setModel');
  }
  async interrupt(): Promise<void> {
    return this.unsupported('interrupt');
  }
  async closeSession(): Promise<void> {
    return this.unsupported('closeSession');
  }

  /** Called by the daemon when a hook event for this provider is ingested. */
  emit(e: AdapterEvent): void {
    for (const l of this.listeners) l(e);
  }

  onEvent(listener: (e: AdapterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
