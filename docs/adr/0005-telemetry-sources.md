# ADR 0005: Context and usage telemetry sources

- Status: Accepted
- Date: 2026-12-13

## Context
Documented sources (capabilities §8–§9): the status line receives `context_window` (window size, current usage with cache split, used/remaining percentage) and, for subscribers, `rate_limits`; OpenTelemetry emits `claude_code.api_request` events and `claude_code.token.usage` metrics with per-request tokens, model, cost and attribution. The transcript has per-message usage but is undocumented.

## Decision
Priority, per measurement:

| Measurement | 1st | 2nd | 3rd |
|---|---|---|---|
| Context occupancy | Status line `current_usage` / `context_window_size` | Last request from OTel | Transcript (labeled undocumented) |
| Token ledger (per request) | OTel `api_request` | Transcript, de-duplicated | — |
| Subscription rate limits | Status line `rate_limits`, shown as "reported by Claude Code" | — | — (never estimated) |

- Status line: TokenMind ships a status-line command that renders one line and forwards the stdin snapshot to the daemon on loopback with a short timeout. Installing it changes user settings, so it requires explicit approval and composes with an existing status line.
- OTel: the daemon exposes an OTLP/HTTP JSON receiver on 127.0.0.1. Enabling it requires setting Claude Code telemetry environment variables, which also needs explicit approval. Identity attributes (`user.email`, `user.account_uuid`, `organization.id`, `user.id`) are dropped on ingest. Prompt content stays redacted (TokenMind never sets `OTEL_LOG_USER_PROMPTS`).
- Every stored value records its source, Claude Code `version` and whether it is measured or derived. The UI shows telemetry quality: `status line`, `otel`, `transcript (undocumented)`, or `unknown`.

## Consequences
- With neither approval given, TokenMind still works, using the transcript fallback with lower, clearly labeled quality.
- `doctor` reports which sources are active and what the user can enable.
