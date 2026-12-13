#!/usr/bin/env node
// @ts-check
/**
 * TokenMind hook client. Claude Code runs it for each registered hook with the hook input on stdin.
 *
 * Rules (docs/capabilities.md §3):
 * - Never print plain text: stdout is either nothing or one JSON object. Plain stdout on SessionStart
 *   or UserPromptSubmit would enter the model's context.
 * - Fail open: whatever goes wrong, exit 0 quickly and let Claude Code continue.
 * - Only SessionStart waits for the daemon's answer (a user-only startup message). Other hooks post
 *   and exit.
 */
import { appendFileSync, mkdirSync, statSync, truncateSync } from 'node:fs';
import path from 'node:path';
import { callDaemon, daemonTarget, newEventId, processElapsedMs, readStdin, resolveDataDir, startDaemonDetached } from './lib.mjs';

const CLIENT = { name: 'tokenmind-hook', version: '0.3.0' };
/** How long SessionStart waits for a daemon it just started (its hook timeout is 3 s). */
const AUTOSTART_WAIT_MS = 1800;
/** Per-event budget for the daemon call, well under each hook's timeout in hooks.json. */
/** @type {Record<string, number>} */
// Stop waits for the handoff check (a checkpoint reads git), within the 3 s the hook is given.
const TIMEOUT_MS = { SessionStart: 1500, SessionEnd: 700, Stop: 2000 };
const DEFAULT_TIMEOUT_MS = 1000;

/**
 * Append one line to the hook error log (bounded at 1 MB). Errors here are ignored.
 * @param {string} dataDir @param {string} hook @param {string} error
 */
function logError(dataDir, hook, error) {
  try {
    const dir = path.join(dataDir, 'logs');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, 'hook-errors.log');
    try {
      if (statSync(file).size > 1024 * 1024) truncateSync(file, 0);
    } catch {
      // no file yet
    }
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), hook, error })}\n`, { mode: 0o600 });
  } catch {
    // never fail because of logging
  }
}

async function main() {
  const raw = await readStdin();
  /** @type {Record<string, unknown>} */
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  const hook = typeof input.hook_event_name === 'string' ? input.hook_event_name : null;
  if (!hook || typeof input.session_id !== 'string' || typeof input.cwd !== 'string') return;

  const dataDir = resolveDataDir();
  const body = {
    eventId: newEventId(),
    source: 'claude-code-hook',
    hookEventName: hook,
    occurredAt: new Date().toISOString(),
    payload: input,
    client: { ...CLIENT, elapsedMs: processElapsedMs() },
  };
  let res = await callDaemon('POST', '/api/v1/events', { timeoutMs: TIMEOUT_MS[hook] ?? DEFAULT_TIMEOUT_MS, body });

  // Not running: start it in the background. SessionStart waits briefly and resends the same event
  // (same eventId, so it is stored once); other hooks just go on.
  let autoStarted = false;
  let notInstalled = false;
  if (!res.ok && (res.error === 'daemon_not_configured' || res.error === 'unreachable')) {
    const auto = startDaemonDetached(dataDir);
    notInstalled = auto.reason === 'not_installed';
    if (auto.started && hook === 'SessionStart') {
      autoStarted = true;
      const deadline = Date.now() + AUTOSTART_WAIT_MS;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 120));
        const target = daemonTarget(dataDir);
        if (!target) continue;
        res = await callDaemon('POST', '/api/v1/events', { timeoutMs: Math.max(200, deadline - Date.now()), body, target });
        if (res.ok) break;
      }
    }
  }

  if (!res.ok) {
    logError(dataDir, hook, res.error ?? `http_${res.status}`);
    if (hook === 'SessionStart') {
      const why = autoStarted
        ? 'starting the TokenMind service in the background; it records from the next event'
        : notInstalled
          ? 'the TokenMind service is not installed. Install it once with `npm install -g tokenmind` (Node.js 24 or newer); the plugin then starts it by itself'
          : res.error === 'daemon_not_configured' || res.error === 'unreachable'
          ? 'daemon not running · run `tokenmind daemon start`'
          : `daemon error (${res.error ?? res.status})`;
      process.stdout.write(JSON.stringify({ systemMessage: `TokenMind: ${why}. Claude Code continues normally.` }));
    }
    return;
  }

  if (hook === 'SessionStart') {
    const out = res.body?.hookOutput;
    /** @type {Record<string, unknown>} */
    const json = {};
    if (out && typeof out.systemMessage === 'string') json.systemMessage = `${out.systemMessage.slice(0, 480)}${autoStarted ? ' · service started automatically' : ''}`;
    // Bounded memory injection is decided and size-checked by the daemon (budgets, §9). Phase 5.
    if (out && typeof out.additionalContext === 'string' && out.additionalContext.length > 0) {
      json.hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: out.additionalContext.slice(0, 16_000) };
    }
    if (Object.keys(json).length) process.stdout.write(JSON.stringify(json));
  } else if (hook === 'Stop') {
    // A user-only line when the daemon asks for a /clear handoff; nothing enters model context.
    const out = res.body?.hookOutput;
    if (out && typeof out.systemMessage === 'string') process.stdout.write(JSON.stringify({ systemMessage: out.systemMessage.slice(0, 480) }));
  }
}

main()
  .catch(() => {})
  .finally(() => process.exit(0));
