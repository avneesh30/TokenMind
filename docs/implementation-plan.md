# TokenMind implementation plan

Derived from `TokenMind_Master_Prompt.md` (§N) and the Phase 1 findings in `docs/capabilities.md` and `docs/adr/`. Native observer mode comes first (ADR 0003). Every phase ends with tests run and `docs/progress.md` updated.

## Scope decisions from Phase 1

| Topic | Decision | Reference |
|---|---|---|
| Mode order | Native observer complete first; managed mode later, API-key only | ADR 0003 |
| Native handoff | Checkpoint, then user runs `/clear`, SessionStart `clear` injects the packet | ADR 0004 |
| Context telemetry | Status line (opt-in) → OTel (opt-in) → transcript fallback | ADR 0005 |
| Token ledger | OTel `api_request` → transcript de-duplicated by `message.id` | ADR 0002, 0005 |
| Quota display | Only status-line `rate_limits`, labeled "reported by Claude Code" | ADR 0005 |
| Hook output | JSON or nothing; never plain stdout; observational hooks `async` | capabilities §3 |
| Zero-token access | `tokenmind` CLI, dashboard, status line; slash commands cost tokens | capabilities §6 |
| Model routing (native) | Plugin agents with `model`; suggestions only; no hook can switch models | capabilities §4, §7 |

## Phase 2: Monorepo, contracts, storage, daemon, onboarding

1. Root workspace: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json` (strict, ESM), ESLint, Prettier, Vitest config, scripts (`dev`, `build`, `lint`, `typecheck`, `test`, `e2e`, `db:migrate`).
2. `packages/contracts`: Zod schemas and types for hook inputs (documented fields only, unknown fields passed through), checkpoint (§6 fields), events, settings, API errors, WebSocket envelopes.
3. `packages/storage`: pick the SQLite binding after checking FTS5 + WAL on Node 24 arm64 (ADR 0001); versioned migrations for all §13 tables; repositories that require `project_id`; FTS sync triggers; UTC timestamps.
4. `packages/core`: state machine (§5) with transactional, idempotent transitions; policy (thresholds, hysteresis, cooldown, rotation limit) with prepare < handoff validation.
5. `packages/adapters`: provider-neutral interface with capability flags and typed `Unsupported` errors; mock adapter.
6. `apps/daemon`: Fastify on 127.0.0.1, local token auth, Host/Origin checks, `/api/v1/health` and `/capabilities`, event ingest endpoint for hooks, WebSocket with cursor replay; idempotent start with a lock file and data dir.
7. Project onboarding: canonical path, Git root, worktrees, symlinks, non-Git projects.
8. `apps/cli`: `tokenmind status`, `tokenmind doctor` (first checks: runtime, daemon, database, FTS, migrations).
9. Tests: state machine, thresholds, isolation, migrations, auth rejection, duplicate events.

## Phase 3: Dashboard

React + Vite + Tailwind with the §12 layout and all screens wired to real endpoints, typed API client, WebSocket live updates, empty/loading/disconnected/error states, dark and light themes, keyboard navigation. Demo data only in an isolated demo mode.

## Phase 4: Native plugin and observability

1. `plugins/claude-code`: manifest, `hooks/hooks.json` (SessionStart, UserPromptSubmit, PostToolUse, PostToolUseFailure, PreCompact, PostCompact, Stop, SessionEnd, SubagentStart/Stop, PostModelSwitch), hook client that posts to the daemon and fails open.
2. Measure hook latency; if Node startup misses the target, switch to a lighter client or the HTTP hook type.
3. Status-line command (render + forward snapshot), installer that composes with an existing status line and asks first.
4. MCP server with the six §7 tools; compact slash commands; `tm-light`, `tm-standard`, `tm-strong`, memory curator and checkpoint reviewer agents.
5. Full `tokenmind doctor` (§8 table), using `claude plugin validate`, `claude plugin details` and `stop_hook_summary` evidence.
6. Runtime tests (open questions in capabilities §13): `systemMessage` stays out of context; status line in the desktop app; `/clear` handoff in CLI and desktop app; mark results **R** in `docs/capabilities.md`.

## Phase 5: Memory, checkpoints, recovery

Deterministic extraction at task boundaries, FTS5 retrieval pipeline (§6), budget packing and dedup (§9), checkpoint atomicity and checksum, `/clear` claim with durable lease (ADR 0004), compaction re-injection, recovery states.

## Phase 6: Managed mode (opt-in, API key)

SDK adapter (`@anthropic-ai/claude-agent-sdk`) with explicit billing disclosure, single-writer lease, fresh successor sessions, programmatic model routing and escalation (§11). If not pursued, document the limitation; native mode remains complete.

## Phase 7: Metrics, validation, hardening, packaging

Token ledger with OTel receiver and transcript fallback, overhead, inefficiency signals, decision engine, self-protection (§9); `self-test`, `simulate`, `test-memory`, `test-handoff`, `benchmark`, `report` (§10); security hardening (§14); production build, bundling and private source maps (§17); install and uninstall scripts.

## Phase 8: Optional

Local embeddings and sqlite-vec after a retrieval evaluation; additional provider adapters.

Mission mode (ADR 0010, proposed): an opt-in autopilot inside the person's own session, built only after its three open checks pass (a live model answer to a plugin-submitted turn, the desktop app, and the interplay with auto compact and queued prompts). Its later layers are fix memory, swarm and project brain.

## Needs the user's approval before it happens

- Updating the Homebrew Claude Code CLI (2.1.220 is older than several documented fields).
- Installing the TokenMind status line into user settings.
- Setting Claude Code telemetry environment variables for the OTel receiver.
- Installing the plugin outside `--plugin-dir` development sessions.
- Any opt-in real smoke test or benchmark that consumes usage.
- `git init` and any commit.
