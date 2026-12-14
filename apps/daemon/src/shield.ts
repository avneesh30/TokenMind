import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { RuntimePaths } from '@tokenmind/core';
import type { ShieldCategory, Store } from '@tokenmind/storage';

const run = promisify(execFile);

/** Where the vault key lives. It is read once, on the first use of the vault. */
export interface KeyStore {
  readonly name: string;
  load(): Promise<Buffer>;
}

const KEYCHAIN_SERVICE = 'TokenMind Secret Shield';
const KEYCHAIN_ACCOUNT = 'vault-key';

/** The macOS Keychain, through `security`, the system's own command (no extra dependency). */
export function keychainStore(): KeyStore {
  return {
    name: 'macOS Keychain',
    async load() {
      try {
        const { stdout } = await run('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'], { timeout: 10_000 });
        const key = Buffer.from(stdout.trim(), 'base64');
        if (key.length === 32) return key;
      } catch {
        // not there yet
      }
      const key = randomBytes(32);
      await run('security', ['add-generic-password', '-U', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-l', KEYCHAIN_SERVICE, '-w', key.toString('base64')], { timeout: 10_000 });
      return key;
    },
  };
}

/** A key file readable only by the person (mode 0600), for systems without the Keychain. */
export function fileStore(file: string): KeyStore {
  return {
    name: `key file ${file}`,
    async load() {
      try {
        const key = Buffer.from((await readFile(file, 'utf8')).trim(), 'base64');
        if (key.length === 32) return key;
      } catch {
        // not there yet
      }
      const key = randomBytes(32);
      await writeFile(file, key.toString('base64'), { mode: 0o600, flag: 'wx' }).catch(async (err: NodeJS.ErrnoException) => {
        if (err.code !== 'EEXIST') throw err;
      });
      return Buffer.from((await readFile(file, 'utf8')).trim(), 'base64');
    },
  };
}

/** A key held in memory only: values stored with it cannot be read after a restart. For tests. */
export function memoryStore(key: Buffer = randomBytes(32)): KeyStore {
  return { name: 'memory', load: async () => key };
}

export function defaultKeyStore(paths: RuntimePaths | undefined, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): KeyStore {
  if (!paths) return memoryStore();
  const choice = env.TOKENMIND_SHIELD_KEYSTORE;
  if (choice === 'memory') return memoryStore();
  if (choice === 'keychain' || (choice !== 'file' && platform === 'darwin')) return keychainStore();
  return fileStore(path.join(paths.dataDir, 'shield.key'));
}

export type RegisterInput = { value: string; kind: string; category: ShieldCategory };

/**
 * Secret Shield's vault: values are kept as AES-256-GCM ciphertext bound to their project, numbered per
 * project by an HMAC fingerprint, and decrypted only to answer `tokenmind secret get` or to mask a text.
 */
export class ShieldVault {
  private key: Promise<Buffer> | null = null;
  private readonly store: Store;
  readonly keys: KeyStore;

  constructor(store: Store, keys: KeyStore) {
    this.store = store;
    this.keys = keys;
  }

  private async keyBuf(): Promise<Buffer> {
    this.key ??= this.keys.load().catch((err: unknown) => {
      this.key = null;
      throw err;
    });
    return this.key;
  }

  private static fingerprint(key: Buffer, projectId: string, value: string): string {
    return createHmac('sha256', key).update(`${projectId}\0${value}`).digest('hex');
  }

  private static seal(key: Buffer, projectId: string, value: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(projectId));
    const body = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  }

  private static open(key: Buffer, projectId: string, sealed: string): string {
    const raw = Buffer.from(sealed, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(projectId));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }

  async register(projectId: string, values: readonly RegisterInput[], session?: string | null): Promise<Array<{ n: number; kind: string; isNew: boolean }>> {
    const key = await this.keyBuf();
    return values.map((v) => {
      const r = this.store.shield.register(projectId, {
        fingerprint: ShieldVault.fingerprint(key, projectId, v.value),
        ciphertext: ShieldVault.seal(key, projectId, v.value),
        kind: v.kind,
        category: v.category,
        session,
      });
      return { n: r.n, kind: v.kind, isNew: r.isNew };
    });
  }

  /** The value of number `n`, counting the use; null when there is none. */
  async reveal(projectId: string, n: number): Promise<{ kind: string; value: string } | null> {
    const row = this.store.shield.take(projectId, n);
    if (!row) return null;
    return { kind: row.kind, value: ShieldVault.open(await this.keyBuf(), projectId, row.ciphertext) };
  }

  /**
   * Every value stored for the project, newest first, for the plugin to hide wherever it appears again
   * (in any later session). Only the plugin and the CLI, holding the local token, read this.
   */
  async known(projectId: string, limit = 1000): Promise<Array<{ n: number; kind: string; category: ShieldCategory; value: string }>> {
    const rows = this.store.shield.ciphertexts(projectId, limit);
    if (rows.length === 0) return [];
    const key = await this.keyBuf();
    return rows.map((r) => ({ n: r.n, kind: r.kind, category: r.category, value: ShieldVault.open(key, projectId, r.ciphertext) }));
  }

  /** Replaces every value stored for the project with its placeholder (longest first). */
  async mask(projectId: string, texts: readonly string[]): Promise<{ texts: string[]; hidden: number }> {
    const rows = this.store.shield.ciphertexts(projectId);
    if (rows.length === 0) return { texts: [...texts], hidden: 0 };
    const key = await this.keyBuf();
    const known = rows
      .map((r) => ({ value: ShieldVault.open(key, projectId, r.ciphertext), mark: `⟦secret:${r.kind}#${r.n}⟧` }))
      .filter((k) => k.value.length >= 4)
      .sort((a, b) => b.value.length - a.value.length);
    let hidden = 0;
    const out = texts.map((t) => {
      let s = t;
      for (const k of known) {
        const parts = s.split(k.value);
        hidden += parts.length - 1;
        s = parts.join(k.mark);
      }
      return s;
    });
    return { texts: out, hidden };
  }
}
