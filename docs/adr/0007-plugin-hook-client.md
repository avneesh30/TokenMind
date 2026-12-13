# ADR 0007: Plugin hook client, status line and MCP server

Status: accepted (Phase 4)

## Context

Every Claude Code hook TokenMind registers runs on the user's machine for every session, prompt and tool call. It must cost zero model tokens (§8), never block Claude Code, and keep working when the daemon is stopped. The status line is the only documented source of context occupancy, but a plugin cannot install one; it lives in the user's own settings. The MCP server runs inside Claude Code for the whole session.

## Decision

- **One hook client for every event:** `scripts/hook.mjs`, plain Node with only `node:*` imports, so it needs no install step inside the plugin cache. It reads the hook input, posts it to `POST /api/v1/events` with its own run time, and exits 0 in every case. It prints JSON or nothing: SessionStart prints a `systemMessage` built by the daemon from recorded data, everything else prints nothing.
- **`node:http`, not `fetch`.** Loading `fetch` measured about 30 ms per hook. With `node:http` the client is p95 59-72 ms including Node's own 25 ms start-up. The HTTP hook type and a snapshot client were not needed.
- **Blocking only where it matters:** SessionStart (3 s handler timeout, 1.5 s daemon budget) because its message must be returned, and SessionEnd (1 s, 0.7 s budget) so the record is sent before Claude Code exits. Every other hook is `async: true`.
- **Fail open:** a missing or slow daemon ends the hook within its budget. The error goes to `logs/hook-errors.log` (bounded at 1 MB, no prompt text). Only SessionStart tells the user, once, that the daemon is not running.
- **Status line by explicit install:** `tokenmind statusline install` shows the change and writes nothing without `--yes`. It copies the script into the data directory (plugin cache paths change on update), saves a backup of `settings.json`, changes only the `statusLine` key, and keeps the user's existing command running first. Uninstall restores it. The script asks the daemon to record and render (300 ms cap) and falls back to a locally computed `disconnected` line.
- **Occupancy is computed by TokenMind** from `current_usage` input-side tokens over `context_window_size`; Claude Code's `used_percentage` is stored as reported, since its meaning changed in 2.1.336. A sample is `stale` when hook events continue more than 2 minutes after it.
- **MCP server without dependencies:** newline-delimited JSON-RPC over stdio. Tools resolve the project from the folder Claude Code runs in, return at most 8,000 characters, and label memory as data. `record_decision` writes a decision with confidence 0.6, never pinned, with secrets redacted. `get_checkpoint` and `save_checkpoint` arrive with checkpoints in Phase 5.
- **Doctor reads, never writes:** plugin state from `claude plugin list --json`, hooks compared with the manifest, the status line from `settings.json` (read-only) and timed with a probe, retrieval and isolation on an in-memory fixture, FTS integrity through a plain connection so the doctor never migrates the user's database.

## Consequences

- No hook adds tokens to the model's context until Phase 5's bounded memory packet.
- Without the status line, context stays `unknown` and the policy takes no action.
- `PostModelSwitch` is not registered while Claude Code 2.1.220 is supported, because its validator rejects it.
- `bin/tokenmind` works in Claude Code but blocks publication to claude.ai's plugin directory; that is acceptable for a local install and revisited at packaging (Phase 8).
