# ADR 0004: Native handoff through /clear and SessionStart

- Status: Accepted; runtime test pending (Phase 4)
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
