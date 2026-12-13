# ADR 0002: Source of measured token usage

- Status: Accepted, revised after the docs check (see ADR 0005 for primary sources)
- Date: 2026-12-13

## Context
§9 requires measured per-turn usage, with cached, uncached and output tokens kept separate, and no fabricated numbers.

Inspection of real local transcripts (field names and counts only, no content) on this machine:

- Transcripts are JSONL under `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl`; subagent transcripts under `<session-id>/subagents/agent-<id>.jsonl` with a `.meta.json`.
- Entries with `type: "assistant"` carry `message.usage` with `input_tokens`, `cache_creation_input_tokens` (split into `cache_creation.ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`), `cache_read_input_tokens`, `output_tokens` (with `output_tokens_details.thinking_tokens`), `service_tier`, `server_tool_use`, and `message.model`.
- **One API message is written as several JSONL lines with identical `usage`.** In the sample, 75 assistant lines mapped to 32 unique `message.id` values; summing per line would overstate usage by more than 2×.
- Each entry has a `version` field (Claude Code build) and `isSidechain`.
- `type: "system"`, `subtype: "stop_hook_summary"` entries record `hookCount`, `hookErrors`, `hookInfos` and `hookAdditionalContext`.
- Two Claude Code builds exist on this machine: Homebrew CLI 2.1.220 and the desktop app's bundled 2.1.345. Transcripts in this project were written by 2.1.345.

## Decision
The official docs state that transcript entries are internal and change between versions (capabilities §9). The transcript is therefore a **fallback** source, not the primary one. Primary sources are the status line and OpenTelemetry (ADR 0005).

When the transcript is used:
- Read incrementally (byte offset per file), parse only `assistant` entries, and **de-duplicate by `message.id`** (fall back to `requestId`).
- Include subagent transcripts and attribute them to their parent session.
- Store usage per message with source file, offset and `version`, and label the source "transcript (undocumented)" everywhere it is shown.
- The parser is versioned and tolerant: unknown fields are ignored; a missing `usage` makes the turn `unknown`, never zero.
- When a primary source covers the same request (`request_id` match), the primary source wins and the transcript value is kept only for cross-checking.
- `stop_hook_summary` entries are used by `tokenmind doctor` as independent evidence that hooks ran.

## Risks
- The transcript format is internal and may change between builds. Mitigations: version-keyed parser, contract tests against recorded fixtures (redacted), and `doctor` reporting when the parser sees an unknown `version`.
- Fixtures must be synthetic or redacted; real transcripts are never committed.
