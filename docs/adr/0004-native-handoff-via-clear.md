# ADR 0004: Native handoff through /clear and SessionStart

- Status: Accepted; built in Phase 5 and checked on Claude Code 2.1.345 (see Results)
- Date: 2026-12-13

## Context
Documented behaviour (capabilities §11): `/clear` fires SessionEnd (`reason: clear`) and then SessionStart (`source: clear`) in a new session with empty context; the old session remains resumable. SessionStart can add context through `hookSpecificOutput.additionalContext`. `/compact` fires SessionStart with `source: compact`, whose output is added to the compacted context.

## Decision
- At the prepare threshold TokenMind writes a validated checkpoint and marks it pending for the workspace.
- At the handoff threshold, and only at a safe boundary (Stop event, no running tools or pending approvals), TokenMind shows the user a message and status-line hint to run `/clear`. It never claims the switch happened.
- On SessionStart `clear` in the same canonical workspace within the claim window (default 30 minutes), the hook claims the pending checkpoint exactly once (durable lease), links the new physical session to the same logical conversation, and injects the continuation packet (≤ 3,000 tokens).
- On SessionStart `compact`, TokenMind re-injects only the active task summary and pinned conventions (bounded), because hook-added context is otherwise summarized away.
- If the claim fails or the checkpoint is invalid, nothing is injected; the status line shows the failure and the copyable continuation prompt remains available.
- A `/clear` without a pending checkpoint starts a new logical conversation unless the user links it from the dashboard.

## Consequences
- Fresh context in the same tab, using only documented behaviour.
- The handoff needs one user action (`/clear`). Fully automatic rotation stays a managed-mode feature (ADR 0003).
- Phase 4 must test this in both the CLI and the desktop app.

## Results (Phase 5, 2026-12-13)
- **Context source.** The policy uses the context figure Claude Code itself reports. The panel reads it with `$.session.usage` and sends it to the service as `source: claude_code` (schema 3). The status line is not needed.
- **Safe boundaries.** The policy runs on Stop. It also runs on a context update that arrives while the session's last event is Stop, so it never acts during a turn.
- **Checkpoint and suggestion.**
  - At 70%: a checkpoint, and the session goes ACTIVE → PREPARING → CHECKPOINT_READY.
  - At 80%, once the rotation gates allow it: a fresh checkpoint, REQUEST_HANDOFF → WAITING_SAFE_BOUNDARY, and one user-only Stop `systemMessage` asking for `/clear`.
  - The Stop hook now waits for this answer, with a 2 s client budget.
- **Context falls back** (compaction): CANCEL. A handoff the person cancelled stays quiet until context falls below the prepare threshold minus hysteresis.
- **SessionEnd `clear`** while a handoff is prepared moves the session to STARTING_SUCCESSOR instead of ENDED.
- **SessionStart `clear`** in the same project and worktree within 30 minutes:
  - the new session registers as ACTIVE_SUCCESSOR in the same logical conversation, with `parentSessionId` set;
  - it claims the checkpoint (`UPDATE … WHERE status = 'pending'`: one winner);
  - it receives the continuation packet within min(3,000, the remaining session cap), recorded as a `continuation` injection;
  - the predecessor goes SUCCESSOR_STARTED → RESTORE_CONFIRMED (ARCHIVED_PREDECESSOR);
  - the successor's first prompt confirms the continuation (→ ACTIVE).
- **A damaged or missing checkpoint**: nothing is injected and the person is told. The predecessor goes to RECOVERY_REQUIRED and the checkpoint is marked `invalid`.
- **SessionStart `compact`**: a summary of the same session is rebuilt from its events (not stored as a checkpoint) and recorded as `compaction`.
- **Live check (headless `claude -p`, stream-json, 2.1.345):**
  - `/clear` fired SessionEnd (`reason: clear`) and, about 70 ms later, SessionStart (`source: clear`) with a new session id;
  - the hook answered with the continuation packet as `additionalContext`;
  - the stored chain matched the design, from PREPARE to CONTINUATION_CONFIRMED.
- **Not yet checked live.** The model turns could not run because that binary's sign-in had expired. Still to check:
  - that the model reads the packet;
  - that a Stop `systemMessage` stays out of model context;
  - the `/clear` flow in the desktop app's Code tab.

## Update: compaction restore is the main path (2026-12-13)
A plugin cannot compact, clear or start a session itself (capabilities §5 and the mod finding). The automatic path that needs no user action is therefore Claude Code's own compaction:
- After every SessionStart `compact`, TokenMind gives the session its task back. The packet is bounded and carries pinned memory, and the restore is recorded as a `compaction` injection.
- The session injection cap counts per context window, because compaction and `/clear` drop the earlier text.
- `/clear` stays available for a fully fresh context.
- The 80% message no longer asks for an action.
