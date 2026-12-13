# ADR 0003: Native mode first; managed mode only with API-key authentication

- Status: Accepted
- Date: 2026-12-13

## Context
The Agent SDK docs state: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK." SDK authentication options are an Anthropic API key, Bedrock, Vertex, Foundry and Claude Platform on AWS. Whether a personal, non-distributed script may use a Pro/Max login is not stated (capabilities §10).

Hooks cannot clear context, start a session or change the model (capabilities §4). Native handoff is possible through `/clear` plus a SessionStart hook (ADR 0004).

## Decision
1. Build native observer mode first and make it complete: memory, checkpoints, `/clear` handoff, observability, token ledger, routing suggestions, dashboard. It runs inside the user's own Claude Code with the login they already use; TokenMind itself makes no model calls.
2. Managed execution mode is a separate, opt-in feature. It authenticates only with an API key or a supported cloud provider that the user configures, and shows before enabling that usage is billed to that account, separately from any Claude subscription.
3. TokenMind never reads, copies or reuses Claude Code's stored login credentials, and never offers "use your Pro/Max plan" for managed mode.
4. The managed adapter is built after native mode is complete (master prompt Phase 6), behind the provider-neutral adapter interface, with the mock adapter used for all automated tests.

## Consequences
- Users on a subscription get the full native product with no extra billing.
- Automatic session rotation and automatic model routing (§5, §11) are available only to users who opt in to API billing.
- If Anthropic later approves or documents subscription use for this case, revisit this ADR.
