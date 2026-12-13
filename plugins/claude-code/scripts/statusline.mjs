#!/usr/bin/env node
// @ts-check
/**
 * TokenMind status line. Claude Code runs it with the session snapshot on stdin (docs/capabilities.md §8).
 * It forwards the snapshot to the daemon (which stores context usage and renders the line) and prints
 * the result. If the user already had a status line, that command runs first and its output is kept.
 * No model call; target under 50 ms of our own work; never fails loudly.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { callDaemon, readStdin, resolveDataDir } from './lib.mjs';

const DAEMON_TIMEOUT_MS = 300;
const PREVIOUS_TIMEOUT_MS = 1500;

/** @param {string} command @param {string} input @returns {Promise<string>} */
function runPrevious(command, input) {
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(out.replace(/\s+$/, ''));
    };
    let child;
    try {
      child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve('');
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done();
    }, PREVIOUS_TIMEOUT_MS);
    child.stdout.on('data', (d) => {
      if (out.length < 8192) out += d;
    });
    child.on('error', done);
    child.on('close', done);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Line from the snapshot alone, for when the daemon cannot answer. @param {any} snap */
function localLine(snap) {
  const cw = snap?.context_window;
  const u = cw?.current_usage;
  const used = u ? (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) : 0;
  const ctx = cw?.context_window_size && used ? `ctx ${Math.round((used / cw.context_window_size) * 100)}%` : 'ctx unknown';
  return `TokenMind | disconnected | ${ctx} | native`;
}

async function main() {
  const raw = await readStdin(1024 * 1024);
  let snap;
  try {
    snap = JSON.parse(raw);
  } catch {
    snap = null;
  }

  /** @type {{ command?: string } | null} */
  let config;
  try {
    config = JSON.parse(readFileSync(path.join(resolveDataDir(), 'statusline.json'), 'utf8'));
  } catch {
    config = null;
  }

  const previous = config?.command ? runPrevious(config.command, raw) : Promise.resolve('');
  const ours = snap && typeof snap.session_id === 'string' ? callDaemon('POST', '/api/v1/telemetry/statusline', { body: snap, timeoutMs: DAEMON_TIMEOUT_MS }) : Promise.resolve(null);
  const [prev, res] = await Promise.all([previous, ours]);
  const line = res && res.ok && typeof res.body?.line === 'string' ? res.body.line : snap ? localLine(snap) : 'TokenMind | no data';
  process.stdout.write(prev ? `${prev}\n${line}` : line);
}

main()
  .catch(() => process.stdout.write('TokenMind | error'))
  .finally(() => process.exit(0));
