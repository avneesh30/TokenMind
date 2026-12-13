import { randomUUID } from 'node:crypto';
import type { AdapterCapabilities, AdapterEvent, AdapterOperation, PromptResult, ProviderAdapter, StartSessionOptions } from './adapter.ts';
import { UnsupportedOperationError } from './adapter.ts';

export interface MockAdapterOptions {
  capabilities?: Partial<AdapterCapabilities>;
  /** Fail the next N startSession calls (successor-failure tests). */
  failStarts?: number;
  /** Deterministic reply for sendPrompt. */
  reply?: (prompt: string, session: MockSession) => string;
  idFactory?: () => string;
}

export interface MockSession {
  id: string;
  cwd: string;
  model: string | null;
  initialContext: string | null;
  prompts: string[];
  closed: boolean;
}

/**
 * Deterministic adapter for CI and the validation engine. It is a mock: results from it
 * must never be reported as real Claude integration results.
 */
export class MockAdapter implements ProviderAdapter {
  readonly id = 'mock';
  readonly displayName = 'Mock adapter (tests only)';
  readonly capabilities: AdapterCapabilities;
  readonly sessions = new Map<string, MockSession>();
  readonly calls: Array<{ op: string; args: unknown[] }> = [];
  private failStarts: number;
  private readonly reply: (prompt: string, session: MockSession) => string;
  private readonly idFactory: () => string;
  private readonly listeners = new Set<(e: AdapterEvent) => void>();

  constructor(opts: MockAdapterOptions = {}) {
    this.capabilities = {
      startSession: true,
      resumeSession: true,
      sendPrompt: true,
      observeEvents: true,
      interrupt: true,
      closeSession: true,
      setModel: true,
      usageReporting: true,
      ...opts.capabilities,
    };
    this.failStarts = opts.failStarts ?? 0;
    this.reply = opts.reply ?? ((p) => `ok: ${p.slice(0, 40)}`);
    this.idFactory = opts.idFactory ?? randomUUID;
  }

  private require(op: AdapterOperation): void {
    if (!this.capabilities[op]) throw new UnsupportedOperationError(this.id, op, 'disabled in this mock configuration');
  }

  private session(id: string): MockSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`mock session not found: ${id}`);
    if (s.closed) throw new Error(`mock session closed: ${id}`);
    return s;
  }

  private emit(providerSessionId: string, type: string, data: unknown = {}): void {
    const e = { providerSessionId, type, at: new Date().toISOString(), data };
    for (const l of this.listeners) l(e);
  }

  async startSession(opts: StartSessionOptions): Promise<{ providerSessionId: string }> {
    this.require('startSession');
    this.calls.push({ op: 'startSession', args: [opts] });
    if (this.failStarts > 0) {
      this.failStarts--;
      throw new Error('mock: successor start failed');
    }
    const id = this.idFactory();
    this.sessions.set(id, { id, cwd: opts.cwd, model: opts.model ?? null, initialContext: opts.initialContext ?? null, prompts: [], closed: false });
    this.emit(id, 'session_started', { cwd: opts.cwd });
    return { providerSessionId: id };
  }

  async resumeSession(providerSessionId: string): Promise<void> {
    this.require('resumeSession');
    this.calls.push({ op: 'resumeSession', args: [providerSessionId] });
    this.session(providerSessionId);
  }

  async sendPrompt(providerSessionId: string, prompt: string): Promise<PromptResult> {
    this.require('sendPrompt');
    this.calls.push({ op: 'sendPrompt', args: [providerSessionId, prompt] });
    const s = this.session(providerSessionId);
    s.prompts.push(prompt);
    const output = this.reply(prompt, s);
    this.emit(providerSessionId, 'prompt_completed', { chars: output.length });
    // Usage is a fixed formula so tests are deterministic; it is not a real measurement.
    return { output, usage: { inputTokens: Math.ceil(prompt.length / 4), outputTokens: Math.ceil(output.length / 4), cacheReadTokens: 0, cacheCreationTokens: 0 } };
  }

  async setModel(providerSessionId: string, model: string): Promise<void> {
    this.require('setModel');
    this.calls.push({ op: 'setModel', args: [providerSessionId, model] });
    this.session(providerSessionId).model = model;
  }

  async interrupt(providerSessionId: string): Promise<void> {
    this.require('interrupt');
    this.calls.push({ op: 'interrupt', args: [providerSessionId] });
    this.session(providerSessionId);
  }

  async closeSession(providerSessionId: string): Promise<void> {
    this.require('closeSession');
    this.calls.push({ op: 'closeSession', args: [providerSessionId] });
    this.session(providerSessionId).closed = true;
    this.emit(providerSessionId, 'session_closed');
  }

  onEvent(listener: (e: AdapterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
