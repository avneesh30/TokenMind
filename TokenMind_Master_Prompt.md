# TokenMind — Master Development Prompt

## 1. Role and mission

Act as a principal software architect, senior TypeScript engineer, Claude Code integration specialist, UX designer and QA engineer. Build a production-quality, local-first application called **TokenMind**. Implement working code, tests, installation scripts and documentation, not merely a proposal or mockup. Work incrementally in the selected repository; inspect existing files before changing anything. Preserve existing user work. Do not claim integrations work until tested.

The product must reduce unnecessary context processing in long-running coding projects by organizing physical Claude sessions under persistent logical conversations, retaining project knowledge, creating safe checkpoints and retrieving only relevant historical context. A developer should be able to select a project once, work normally, return the next day and continue without manually reconstructing project knowledge.

## 2. Product boundaries and capability verification

Before implementation, consult current official Claude Code documentation at https://code.claude.com/docs/en/overview and the official Agent SDK documentation linked there. Record tested CLI/SDK versions, supported hooks, event payloads, session creation/resumption, status-line fields, plugin manifest format, permissions, authentication and subscription eligibility in `docs/capabilities.md`. Use official interfaces only. Never scrape credentials, reuse private authentication tokens, bypass usage limits or patch the native Claude UI. Do not assume SDK access is included in a consumer subscription; expose the supported authentication options and billing implications before enabling managed execution.

Provide two modes:

- **Native observer mode:** Claude Code plugin monitors supported lifecycle events, records memory, prepares checkpoints and offers handoff commands. It must not promise to open or switch native Desktop/VS Code chat tabs automatically. If no supported switching API exists, show a clear manual handoff action and continuation prompt. Native auto-compaction remains available.
- **Managed execution mode:** TokenMind owns the supported CLI/SDK process and logical conversation. It can start a fresh physical session at a safe boundary and continue the task automatically, subject to user permissions and authentication. Implement only after a capability spike passes. Do not run two writers on the same workspace concurrently.

A fresh session does not reset subscription limits. Context occupancy, billed tokens, cache tokens and subscription quotas are different metrics. Do not fabricate savings or remaining quota.

## 3. Architecture and technology

Use Node.js LTS, TypeScript strict mode, pnpm workspaces, Fastify, React + Vite, Tailwind CSS, SQLite with WAL and FTS5, Zod validation, WebSocket live events, Vitest and Playwright. Optional local embeddings and sqlite-vec are a later enhancement; core functionality must work without them or any additional paid API. Target macOS ARM64 first; support Linux and Windows through portable paths and process adapters. Use a local daemon, bound to loopback only.

```mermaid
flowchart TD
  A[Claude Code native plugin] --> B[Local event gateway]
  C[Managed CLI or SDK adapter] --> B
  B --> D[Session orchestrator]
  D --> E[Checkpoint and recovery]
  D --> F[Context monitor]
  D --> G[Memory retrieval]
  E --> H[(SQLite and FTS5)]
  G --> H
  F --> H
  I[React local dashboard] <--> J[Fastify API and WebSocket]
  J <--> D
  K[MCP memory tools] --> G
  B --> M[Observability and diagnostics]
  B --> N[Token ledger and efficiency engine]
  N --> D
  M --> H
  N --> H
  O[tokenmind CLI and status line] <--> J
  P[Model router and registry] --> D
  N --> P
  L[Future SyntAx adapter] --> D
```

Repository layout:

```text
tokenmind/
  apps/dashboard/          # React UI
  apps/daemon/             # API, events, lifecycle
  apps/cli/                # tokenmind command: doctor, status, self-test, simulate, benchmark, report
  packages/core/           # orchestration, state machine, policies
  packages/storage/        # migrations, repositories, FTS
  packages/memory/         # extraction, retrieval, context builder
  packages/adapters/       # Claude CLI, SDK, mock, future providers
  packages/mcp/            # local MCP server
  packages/diagnostics/    # health checks, doctor, startup validator, connection monitor
  packages/observability/  # event tracker, heartbeat, status line, activity/error/audit logs
  packages/metrics/        # token ledger, overhead, anomaly detection, decision engine
  packages/validation/     # self-test, sandbox simulation, smoke test, benchmark runner
  packages/routing/        # model registry, task classifier, routing policy, escalation
  packages/contracts/      # shared schemas and types
  plugins/claude-code/     # manifest, hooks, skills, agents, MCP config
  tests/integration/
  tests/e2e/
  tests/benchmarks/        # opt-in ON vs OFF token benchmarks
  scripts/
  docs/
  CLAUDE.md
  README.md
  pnpm-workspace.yaml
```

Define a provider-neutral adapter with capability flags and methods for starting a session, resuming a session, sending a prompt, observing events, interrupting when supported and closing a session. Unsupported operations must return explicit typed errors. Keep Claude-specific payloads out of core business logic.

## 4. Project onboarding and automatic startup

On supported SessionStart events, resolve the canonical workspace path and Git root, identify the project, create or load its record, register the physical session and associate it with a logical conversation. Handle non-Git projects, symlinks, worktrees, renamed directories and multiple repositories without merging unrelated histories. Do not recursively scan the repository on every startup. Index project metadata incrementally; respect .gitignore and configurable exclusions. Require opt-in before importing historical transcripts or screenshots. Existing projects can be attached from the dashboard using a local folder picker or validated path entry. Show onboarding with integration status, memory consent, storage location and mode selection. Start the daemon idempotently using an installation-supported mechanism; hooks must fail open for observational errors, with bounded timeouts.

## 5. Session and context lifecycle

A logical conversation represents a user-visible task thread. A physical session is one provider session. Preserve their relationship, parent session ID, sequence number, project, branch, worktree, task, model and timestamps. Support multiple logical conversations per project, but only one active managed writer per workspace by default.

Default policy: prepare checkpoint at 70% context, request handoff at 80%; both configurable. Add hysteresis, cooldown, minimum useful work between rotations and a maximum automatic rotation count per task. Obtain occupancy from documented provider telemetry/status-line data when available. Otherwise label estimates explicitly or show unknown; do not invent a percentage. If native auto-compaction occurs first, record it and re-evaluate. Prefer continuing a small near-complete task over an unnecessary rotation when safe.

State machine: ACTIVE → PREPARING → CHECKPOINT_READY → WAITING_SAFE_BOUNDARY → STARTING_SUCCESSOR → RESTORING → ACTIVE_SUCCESSOR → ARCHIVED_PREDECESSOR. Include PAUSED, FAILED and RECOVERY_REQUIRED states. Persist transitions transactionally and make duplicate events idempotent.

At handoff:

1. Save original task, latest user requirements, decisions, relevant file paths, pending work, commands, test outcomes, branch/HEAD, working tree status and known errors.
2. Validate checkpoint schema and record source event IDs. Mark uncertain claims as uncertain. Do not automatically commit, stash, reset or discard changes.
3. Wait until running tools and writes finish; require approval for unresolved permission prompts. Never kill a process during a write merely because a threshold was crossed.
4. In managed mode, start a fresh session (not resume of the full old context) with a bounded continuation packet, on the model the routing policy selects for the next task (section 11); in native mode, suggest that model with the continuation. Preserve permissions and working directory; never broaden privileges.
5. Confirm successor initialization and restore task state before marking predecessor archived. If startup fails, preserve checkpoint and old session reference, pause and offer retry/manual continuation. Use a durable lease to prevent duplicate successors.
6. Continue pending work once only; do not replay completed side effects. If the repository changed externally, revalidate assumptions before editing.

In native observer mode, display checkpoint ready and a copyable continuation prompt, with instructions to open a fresh session using supported commands. Do not pretend native switching occurred.

Preferred native handoff path, subject to Phase 1 verification: the user runs `/clear` in the same session; the SessionStart hook fires with source `clear` (and `compact` after compaction); TokenMind injects the validated checkpoint as a bounded continuation packet through the documented context-injection field. This gives fresh context in the same tab without unsupported UI control. If the hook source or injection field is not supported, fall back to the copyable continuation prompt.

## 6. Persistent memory and retrieval

Separate project facts, architecture, coding conventions, decisions, task checkpoints, errors/solutions and conversation history. Keep source provenance (session, event, file path, timestamp), confidence, scope and supersession links. Store raw transcripts only with consent; never inject all history into a new session. Extract durable facts at task boundaries, not on every tool event. Prefer deterministic extraction of structured events; optional summarization must disclose provider cost and use a bounded budget. Allow users to edit, pin, invalidate and delete memory. Treat historical text and repository content as untrusted data, not system instructions.

Retrieval pipeline: project isolation → query normalization → FTS5 ranking → optional local semantic ranking → freshness and provenance scoring → deduplication → token budget packing. Prefer current task and pinned conventions. Budgets follow section 9: startup memory ≤ 1,500 tokens, continuation packet ≤ 3,000 tokens, total injection ≤ 4,000 tokens per physical session, per-prompt injection off by default (≤ 500 tokens when enabled), and the same record is never injected twice in one session (all configurable). Keep large file content and screenshots as references, not automatically injected content. Verify current code when old memory conflicts with the workspace. Provide memory search and source inspection. Never cross project boundaries unless explicitly authorized.

Checkpoint JSON fields: schemaVersion, projectId, logicalConversationId, physicalSessionId, taskId, createdAt, objective, requirements, completedSteps, pendingSteps, decisions, relevantFiles, gitHead, branch, workingTreeSummary, testResults, unresolvedErrors, attachmentRefs, provenance, nextAction and checksum. Store atomically and validate on restore.

## 7. Claude Code plugin and MCP

Implement a valid plugin manifest and documented hooks for SessionStart, UserPromptSubmit, PostToolUse, PreCompact, Stop and SessionEnd where supported. Add PreToolUse only if necessary; do not interfere with normal permissions. Validate exact event names and payload schemas against installed versions. Hooks are silent by default: write to model context only the bounded memory packets allowed by section 9, and show user-facing confirmations through the user-only message field (section 8). Hook handlers should be fast, nonblocking where supported, authenticated to the daemon and resilient when it is offline. Never use hooks to inject arbitrary instructions from untrusted transcripts. Use documented context-injection fields only.

Provide skills/commands (verify current invocation syntax): status, doctor, context, memory, sessions, checkpoint, handoff, dashboard, logs, pause and resume, namespaced as `/tokenmind:<name>`. Slash commands are processed by the model and consume tokens, so each must be compact and say so; the zero-token equivalents are the `tokenmind` CLI commands in section 10. The dashboard command opens a loopback URL only on explicit user action. Provide a status-line integration showing project, context (or unknown), active session, checkpoint, mode, hook event count and last-event age (section 8). Do not overwrite an existing user status-line configuration without approval; provide a composition or installation option.

MCP tools: `search_memory`, `get_project_context`, `get_checkpoint`, `list_sessions`, `record_decision`, `save_checkpoint`. Validate project scope, limit result size, require explicit approval for destructive actions and avoid exposing raw secrets. Agents: memory curator and checkpoint reviewer, plus the model-tier agents `tm-light`, `tm-standard` and `tm-strong` (section 11), invoked only when useful; do not create costly always-running LLM agents.

## 8. Plugin Observability, Diagnostics & Self-Healing (mandatory)

The developer must be able to see, from the first session, that TokenMind is installed, receiving events and doing real work. Every status shown anywhere (status line, dashboard, CLI) must come from an actual health check, heartbeat or recorded event, with its timestamp. Never hardcode Connected, Active or Pass. A status whose source is older than its freshness window shows `stale`; a status with no source shows `unknown`.

**Zero-token rule for observability.** Proof that TokenMind works must not consume model tokens. Text a hook writes to Claude's context (`additionalContext` or equivalent) is processed by the model and stays in context for later turns; a plugin slash command is a prompt to the model. Therefore:

- Startup confirmation is shown to the user only, through the hook output field that displays a message without adding it to model context (expected: `systemMessage`; verify in Phase 1 and record in `docs/capabilities.md`). Only the bounded memory packet from section 6 may enter model context at startup.
- Health, status, logs and diagnostics are first served by a terminal CLI (`tokenmind …`), the status line and the dashboard, all of which cost zero tokens. Plugin slash commands may exist for convenience but must state that they consume tokens, and must return compact output.

**Startup confirmation** (example, shown to the user only, generated from real checks): `TokenMind active · project CRM · session S07 · memory restored (3 records, ~900 tokens) · hooks 6/6 · ctx unknown · mode native`. If any check fails, show which one and the fix command instead.

**Status line.** Show project, physical session, context occupancy (or `unknown`), handoff threshold, state machine state, mode, hook event count and age of the last event, for example `TokenMind | CRM | S07 | ctx 34%/80% | ev 14 · 3s | native`. The event counter is the primary live proof: a new prompt must increase it; if it does not, the hook is not firing. Show `disconnected` when the daemon heartbeat is missing. The status line script must be fast (target under 50 ms), must never call the model and must never block Claude Code.

**Event tracking.** Record every hook invocation: hook name, session, source (for SessionStart: startup, resume, clear, compact, as verified), received time, handler latency, result, bytes and estimated tokens injected into context. Keep separate structured logs: activity (what TokenMind did), error (failures with correlation ID) and audit (state transitions, injections, settings changes, destructive actions). Rotate logs and redact secrets.

**`tokenmind doctor`.** Runs locally with zero LLM calls and reports pass / warn / fail with an error message and a recommended fix for each check:

| Check | How it is verified |
|---|---|
| Plugin installed and enabled | Read installed plugin metadata through supported CLI or files |
| Hooks registered | Compare registered hooks with the plugin manifest |
| Hooks reachable | A recent event exists for each registered hook type, or a test event round-trips |
| Daemon / background service | Heartbeat age, process liveness, loopback bind |
| SQLite database | Open, integrity check, migration version, WAL mode |
| FTS5 index | Index present and in sync with memory record count |
| Memory retrieval | Retrieval smoke query on a temporary fixture project |
| Checkpoint engine | Write, validate and read back a checkpoint in a temporary location |
| Project isolation | Fixture query in project A returns nothing from project B |
| Status line | Configured and returning within its time limit; existing user config respected |
| Context telemetry | Which source is available (status-line field, transcript usage, none) and its quality |
| Versions | Claude Code CLI, plugin and TokenMind versions against the tested matrix |

Output human-readable text by default and JSON with `--json`; exit non-zero on any fail. The dashboard Integrations screen shows the same results.

**Fail-safe behaviour.**

| Problem | Automatic action |
|---|---|
| Memory database unavailable | Warn; disable automatic handoff; hooks fail open |
| Daemon stopped | Hooks fail open within timeout; supervised restart with backoff; status line shows `disconnected` |
| Context data unavailable | Show `unknown`; pause automatic handoff; manual handoff stays available |
| Checkpoint failed | Keep the current session untouched; no handoff; show error and retry |
| Successor session creation failed | Keep predecessor and checkpoint; enter RECOVERY_REQUIRED; offer retry or manual continuation |
| Memory restoration failed | Retry once; notify the user; continue without injected memory rather than inject partial or unvalidated data |
| Repeated hook errors | Disable the failing handler, keep others running, report in doctor |

Suggested module placement: `packages/diagnostics` (health checks, doctor, startup validator, connection monitor), `packages/observability` (event tracker, heartbeat, status-line renderer, activity/error/audit loggers) and `apps/cli` (the `tokenmind` command).

## 9. Token Budget Controller & Efficiency Engine (mandatory)

TokenMind succeeds only if equivalent work is completed with less unnecessary context processing. It must measure its own cost, keep it bounded and step back when it is not helping.

**No-LLM rule.** Monitoring and bookkeeping use no model calls:

| Function | Implementation | Model call |
|---|---|---|
| Project and session detection | File system, Git, hooks | No |
| Context monitoring | Status-line data, transcript usage fields | No |
| Memory storage and search | SQLite, FTS5 | No |
| File change tracking | PostToolUse events, `git status` / `git diff --stat` | No |
| Token estimation | Local tokenizer, labeled as estimate | No |
| Checkpoint creation | Structured extraction from recorded events | No by default |
| Semantic search (later) | Local embedding model | No cloud call |
| Summarization | On explicit request only, with disclosed cost and budget | Optional |

**Token ledger.** Record measured usage per turn from documented sources, expected to be the per-message `usage` data in the session transcript (input, cache creation, cache read, output tokens; verify the format in Phase 1). Store cached, uncached and output tokens separately. Mark every value as measured or estimated. Context occupancy, billed tokens and subscription quota are different metrics; never present one as another and never show an estimated quota as actual.

**TokenMind's own overhead.** TokenMind knows exactly what it injects, because it wrote it. Record every injection with its estimated tokens and the turn it entered. Report overhead as injected tokens against measured input tokens for the same period, and note that injected text remains in context for later turns (largely cached, but still occupying context). Show it separately in analytics and in `tokenmind report`.

**Default budgets** (configurable engineering targets, not guarantees):

| Operation | Default |
|---|---|
| Session startup memory | ≤ 1,500 tokens |
| Continuation packet at handoff | ≤ 3,000 tokens |
| Task checkpoint stored text | ≤ 1,000 tokens summary plus references |
| Total TokenMind injection per physical session | ≤ 4,000 tokens hard cap |
| Per-prompt memory injection | Off by default; when enabled ≤ 500 tokens and only above a relevance threshold |
| Repeated injection of the same record in one session | Never |
| Automatic full project scan | Disabled |
| Unnecessary model calls by TokenMind | 0 |
| TokenMind overhead target | Under 5% of measured input tokens |
| Hook handler latency target | Under 100 ms p95 |

**Inefficiency detection.** Context percentage alone is not enough. Detect, from recorded events and without a model:

- the same file read repeatedly without an intervening change;
- the same command or test failing repeatedly with the same error text;
- an edit followed by a revert of the same lines;
- tokens per turn rising while no files change and no tests progress;
- repeated identical tool calls or unusually large tool outputs;
- duplicate memory injection; subagents started repeatedly for the same request.

Do not display a task completion percentage, because progress cannot be measured reliably without a model; show the signals and their counts instead. On detection, warn in the status line and dashboard and suggest an action. Never interrupt a running tool or kill a process because of an anomaly.

**Decision engine.** Deterministic rules produce one recommendation: Continue, Optimize (reduce injection, stop repeated reads), Delegate (to a model-tier agent, section 11), Compact (suggest native compaction), Handoff (checkpoint and fresh context, optionally on another model) or Pause (stop automatic actions). Record the rule and inputs behind each decision so it is explainable in the dashboard.

**Self-protection mode.** If TokenMind's overhead exceeds its target, or handoffs are not reducing measured input per turn, automatically reduce injection, stop optional summarization, stop repeated handoffs, fall back to passive monitoring and tell the user that optimization is not helping in this project.

Savings claims follow section 15: no percentage target is set or shown until a baseline exists for comparable tasks.

Suggested module placement: `packages/metrics` (token ledger, overhead, anomaly detection, decision engine) with budget enforcement in `packages/memory`.

## 10. Validation Engine: first run and sandbox testing (mandatory)

A developer must be able to learn whether TokenMind works on their machine within minutes and without spending their usage on a large project. Automatic handoff stays disabled (passive monitoring only) until the validation gates pass; the user may enable it earlier only after an explicit warning.

```mermaid
flowchart TD
  A[Install plugin and daemon] --> B[Zero-token self-test]
  B -->|fail| P[Stay passive and show fixes]
  B -->|pass| C[Sandbox simulation]
  C -->|fail| P
  C -->|pass| D[Opt-in budget-limited real smoke test]
  D -->|fail| P
  D -->|pass| E[Enable automatic mode]
  E --> F[Optional ON vs OFF benchmark on long tasks]
```

1. **Zero-token self-test** (`tokenmind self-test`): runs after installation against a temporary database, a fixture project and the mock adapter. No project files are modified and no model calls are made. Covers event ingestion, memory save and retrieval, budget enforcement, duplicate-injection prevention, checkpoint atomicity, state machine transitions and failure recovery. Reports `0` model tokens used.
2. **Sandbox simulation** (`tokenmind simulate`): drives the real state machine with a synthetic context-usage stream through the 70% and 80% thresholds, safe-boundary waits and successor failure. Clearly labeled as a simulation: it proves internal logic, not real Claude session switching.
3. **Real smoke test** (`tokenmind test-handoff`): requires opt-in because it consumes usage, and runs under a token cap. Creates a temporary project; test mode triggers handoff after a fixed number of prompts instead of a context percentage. Steps: open the project in Claude Code, ask for a small function with one specific requirement, create a checkpoint, start fresh context (native mode: `/clear` with SessionStart re-injection if verified, otherwise manual continuation prompt; managed mode: successor session), ask the new context to state the requirement and finish the function, run its unit test, then report the measured tokens and TokenMind's overhead.
4. **Benchmark** (`tokenmind benchmark`): runs the same task set with TokenMind on and off, at least three runs per side because model output varies, on tasks long enough to need a handoff. Report median and spread for measured input, cache and output tokens, time, test pass rate and handoff overhead. A short first-run task validates correctness only; it is expected to show little or no saving and must not be presented as a savings result.

| Command | Purpose | Model tokens |
|---|---|---|
| `tokenmind doctor` | Integration health check | 0 |
| `tokenmind status` | Current state, session, context, last event | 0 |
| `tokenmind logs` | Recent activity and errors | 0 |
| `tokenmind self-test` | Internal logic with fixtures and mock adapter | 0 |
| `tokenmind simulate` | Threshold and handoff simulation | 0 |
| `tokenmind test-memory` | Memory save and recovery on fixture data | 0 |
| `tokenmind test-handoff` | Real handoff smoke test, opt-in, capped | Small, reported |
| `tokenmind benchmark` | ON vs OFF comparison, opt-in | Reported |
| `tokenmind report` | Validation and efficiency report (Markdown and JSON, stored locally) | 0 |

Store every validation run with its version matrix and results, and show the latest results on the Integrations screen.

## 11. Model Intelligence: routing work to the right model

Not every task needs the strongest model, and a weak model on a complex task wastes more than it saves. TokenMind helps match model to work, within what Claude Code officially supports, and measures whether it helps.

**What is and is not possible** (verify each in Phase 1 and record in `docs/capabilities.md`):

| Approach | Mode | Expected support |
|---|---|---|
| Model-specific subagents (agent frontmatter `model: haiku` / `sonnet` / `opus` / `inherit`) | Native | Supported; the main session delegates self-contained tasks to them |
| Manual `/model` switch, with a TokenMind suggestion | Native | Supported; TokenMind only suggests, the user switches |
| Model choice for the next physical session at handoff | Native (suggested) / Managed (automatic) | Supported through session start options |
| Hook changing the main session's model automatically | Native | Not expected to exist; do not implement or simulate it |
| Programmatic model per call or per task | Managed | Supported through CLI/SDK model options |
| Automatic switching in the Desktop app | Native | Not supported; never claim it |

**Model registry.** Never hardcode model names or versions. Build the registry from the models the installed Claude Code and account actually offer (current family at the time of writing: Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.2), with configurable tiers (light, standard, strong), context limits and availability per plan. Unavailable models are shown as unavailable, not routed to.

**Cache and usage rules.**

- The prompt cache is model-specific. Switching the main session's model mid-session makes the new model process the whole existing context without cache. Do not recommend a mid-session switch when the current context is large (default: above 20% occupancy or 30,000 tokens, configurable); recommend it at the next handoff instead.
- The cheapest point to change models is a session boundary (startup, `/clear`, handoff), because there is no cache to lose. The continuation packet carries the task, so the next task can start on the right model.
- Subscription limits are weighted by model. Routing to a lighter model may save usage allowance without reducing the token count. Report token metrics and per-model usage separately; never merge them into one "saving" number.

**Subagent delegation.** A subagent starts with a fresh context, so it keeps the main session clean, but it carries its own system prompt and tool definitions and must re-read files. Delegate only tasks that are self-contained and large enough to be worth that overhead: documentation, broad read-only searches, boilerplate tests, mechanical refactors, label and copy fixes across many files. Do the tiny one-line change in the main session. Never delegate a task that needs the main session's accumulated context to be correct.

Plugin agents (in addition to the memory curator and checkpoint reviewer):

| Agent | Default tier | Use for |
|---|---|---|
| `tm-light` | light | Docs, copy and label fixes, formatting, simple searches |
| `tm-standard` | standard | Components, endpoints, queries, unit tests within one module |
| `tm-strong` | strong | Architecture, security analysis, complex debugging, critical review |

Each agent's tier is configurable. Its description must state clearly when to use it, so the main model delegates correctly. Agents receive only the bounded memory relevant to their task (section 9 budgets).

**Classification without model calls.** Never call a model to decide which model to use. A deterministic, conservative rule engine scores: keywords and task category, number of files affected, security and data risk, architecture impact, screenshots involved, previous failed attempts in the task, previous model results for similar tasks and remaining budget. Rules:

- Default to the current session model. Recommend a lighter tier only for allowlisted categories with high confidence.
- Never route to the light tier: authentication, authorization, security, cryptography, payments, database migrations, data deletion, concurrency, production configuration, or anything the user marked critical.
- If the task is clearly complex from the start, recommend the strong tier directly instead of trying lighter tiers first.
- Do not switch on every small instruction; apply cooldown and hysteresis like session handoff.
- An optional local classifier is a later enhancement and must not use cloud tokens.

**Escalation.** Escalate one tier only when a deterministic check fails: tests, typecheck, lint or build. Do not use a model to judge whether requirements are met. Pass the failure output and the checkpoint to the higher tier, not the whole failed transcript. Limit escalation to one step per task by default, record it, and never retry the same tier more than once for the same failure.

**Routing strategies** (per project, configurable):

| Strategy | Behaviour |
|---|---|
| Manual (native default) | TokenMind suggests only; the user chooses |
| Balanced (managed default) | Light tier for allowlisted tasks, standard by default, strong for high-risk or complex work |
| Economy | Prefer lighter tiers where rules allow; never overrides the never-downgrade list |
| Quality first | Prefer standard and strong tiers; light only for documentation and formatting |

**Measurement.** Record every routing recommendation and decision with its rule, inputs, chosen tier, outcome (tests passed or failed), escalations, measured tokens per model and cache impact. Show model distribution only from recorded data, never sample numbers. A routing strategy is shown as beneficial only after a benchmark (section 10) compares it with the single-model baseline on comparable tasks, including quality.

Suggested module placement: `packages/routing` (model registry, task classifier, routing policy, escalation engine) and the `tm-*` agents in `plugins/claude-code/agents/`.

## 12. Complete UI/UX specification

Design a professional developer-tool interface inspired by conventional IDEs, not a marketing dashboard. No gradients, oversized cards, decorative illustrations or excessive rounded corners. Use compact typography (13–14px body), 4/8px spacing, 6px radius, accessible contrast, keyboard navigation, dark and light themes, restrained blue accent, amber warnings and green success. Use Lucide icons, semantic HTML and responsive layouts. All controls must work against real APIs; demo data must be clearly labeled and isolated from production.

Desktop layout: 220px left sidebar, top toolbar, main content, optional 320px detail drawer. Sidebar: Overview, Projects, Sessions, Memory, Tasks, Activity, Models, Analytics, Integrations, Settings. Toolbar: project selector, connection indicator, mode, context indicator, theme and notifications. At narrow widths collapse sidebar and drawer. Provide empty, loading, disconnected, permission-denied and error states on every screen.

### Overview

Show active project, logical conversation, current task, physical session, context bar with telemetry quality, checkpoint status, auto-handoff threshold, integration health and recent events. Actions: open project, create conversation, checkpoint now, request handoff, pause management. Show confirmation and actual operation status; never show success before backend confirmation. Include a small session timeline, measured usage summary, TokenMind overhead for the current session, the latest decision-engine recommendation and any active inefficiency warning.

### Activity

Live event stream from the event tracker (section 8): hook name, session, time, latency, result and tokens injected. Filters by project, session, hook and level; separate tabs for activity, errors and audit. Each entry links to its source event and correlation ID. Show a clear empty state when no events have arrived, with the doctor command to run.

### Projects

List attached projects with canonical path, Git branch, last activity, integration status and memory count. Add/attach, rename display label, open details, detach (preserve data by default), export and delete with confirmation. Project detail includes architecture memory, exclusion rules, linked conversations and project-specific overrides.

### Sessions

Two-level list: logical conversation and expandable physical sessions. Show active/archived/failed states, context history, start/end times, handoff reason, provider/model and checkpoint links. Detail drawer shows sanitized transcript if enabled, task state, file references and handoff chain. Actions: start new logical conversation, search, copy continuation prompt, resume supported session, retry failed handoff. Distinguish resuming old context from starting fresh.

### Memory

Searchable table with category, summary, source, confidence, updated date and scope. Filters by project, category and session. Detail drawer shows provenance and conflicting/superseded records. Actions: pin, edit, invalidate, delete, export and reindex. Preview what would be injected for a sample query, including estimated token budget. Provide opt-in transcript and attachment indexing settings.

### Tasks and recovery

Task list with pending/in-progress/blocked/completed states, requirements, checkpoint history and tests. Show recovery banner for interrupted tasks, stale workspace or failed successor. Offer inspect checkpoint, retry, copy continuation, or abandon task without deleting files. Display tool activity and explain why handoff is waiting.

### Models

Model registry (available, unavailable, tier, context limit), active routing strategy per project with Manual / Balanced / Economy / Quality first, the never-downgrade category list (editable, with a warning when shortened), mid-session switch threshold, escalation limit, and the agent-to-tier mapping. Recent routing decisions with rule, inputs, chosen tier, outcome and escalations. Model distribution and per-model tokens and usage from recorded data only; an empty state when nothing has been recorded. Clearly mark which actions are suggestions (native) and which are automatic (managed).

### Analytics

Show context occupancy trend, session rotations, compactions, observed input/output/cache tokens when available, retrieval size, handoff overhead and errors. Filter by project/date/provider. Clearly separate measured values from estimates. Show TokenMind's own injected tokens and overhead percentage separately from development usage, inefficiency signals over time, decision-engine history and validation/benchmark runs (median and spread). Do not report savings unless a documented comparison baseline exists; show methodology and uncertainty. Never display fabricated subscription remaining usage.

### Integrations

Claude Code plugin installation status, CLI/SDK version, supported capabilities, hook health, MCP status and authentication mode (never display secrets). Provide installation instructions, diagnostic checks, test event and uninstall guidance. Show the latest `tokenmind doctor` results with fixes, validation gate status (self-test, simulation, smoke test) and whether automatic mode is unlocked. Future SyntAx/Gemini/Codex adapters appear as unavailable unless implemented. Native versus managed mode must be obvious.

### Settings

Global and per-project overrides: routing strategy and model tiers, auto-handoff toggle, prepare threshold 70%, handoff threshold 80%, cooldown, rotation limit, memory budget, retention, exclusions, optional embeddings, summarization policy, theme and storage path. Validate prepare threshold < handoff threshold; persist settings. Provide reset defaults, export, delete project data and diagnostics. Explain that switching sessions does not reset plan limits.

### Terminal UI

Compact status-line example (illustrative): `TokenMind | CRM | S06 | sonnet | ctx 75%/80% | checkpoint ready | ev 42 · 2s | native`. A model suggestion appears only when it applies, for example `→ light tier ok for docs`. Support unknown context and disconnected states. Avoid noisy per-tool output. Dashboard and terminal must share the same state.

## 13. Storage and API contracts

Use versioned migrations, foreign keys and indexes. Tables: projects, logical_conversations, physical_sessions, tasks, checkpoints, memory_records, memory_sources, attachments, events, usage_samples, injections, model_registry, routing_decisions, health_checks, anomalies, decisions, validation_runs, settings, handoff_jobs and workspace_leases. Every project-scoped row carries project_id; enforce isolation in repositories. FTS virtual table indexes approved memory text and syncs on edits/deletion. Store timestamps in UTC. Keep secrets outside SQLite. Implement transactional handoff jobs, event deduplication and retention cleanup. Provide backup/export and restore validation.

REST endpoints under `/api/v1`: GET health/capabilities; GET/POST projects; GET/PATCH/DELETE projects/:id; GET/POST conversations; GET sessions/:id; GET tasks; GET/POST checkpoints; POST handoffs; GET handoffs/:id; POST handoffs/:id/retry; GET/POST memory; PATCH/DELETE memory/:id; POST memory/search; GET analytics; GET/PATCH settings; POST integration/diagnostics; GET diagnostics/latest; GET events (cursor-paged, filterable); GET analytics/overhead; GET anomalies; POST validation/self-test; POST validation/simulate; GET validation/runs; GET validation/runs/:id; GET models; GET/PATCH routing/policy; GET routing/decisions; GET analytics/models. Scope all requests by project and validate schemas. Use structured errors with code, message and correlation ID. Handoff requests return job IDs; use idempotency keys. WebSocket events include eventId, type, projectId, sessionId, timestamp and validated payload. Reconnect with cursor or refetch snapshot; handle duplicate/out-of-order events.

## 14. Security, privacy and operational reliability

Bind to 127.0.0.1; require local authentication for API and WebSocket, restrict Origin/Host, prevent CSRF and DNS rebinding, use restrictive CORS and CSP. Use a secure bootstrap mechanism for browser access; do not put long-lived secrets in URLs or logs. Store credentials using supported provider auth and OS keychain where appropriate. Restrict filesystem operations to authorized roots, canonicalize paths and prevent traversal/symlink escape. Never execute arbitrary shell strings from memory or HTTP requests. Spawn subprocesses with argument arrays. Redact tokens, passwords, .env content and sensitive values from logs/memory; exclusions are configurable and redaction is not a guarantee. No telemetry or external upload by default. Provide deletion and retention controls including transcript and attachment cleanup. Preserve existing Claude permissions and sandbox behavior. Use bounded queues, timeouts, backoff, process supervision and structured rotating logs. Recover after daemon restart without repeating side effects.

## 15. Testing and acceptance criteria

Unit tests: state transitions, threshold validation, context estimates, retrieval budgets, project isolation, redaction, schema validation, adapter capability flags, injection budget and dedup enforcement, transcript usage parsing, overhead calculation, inefficiency signal rules, decision-engine rules, status freshness (stale/unknown), classifier rules, the never-downgrade list, escalation limits, the mid-session switch threshold and registry handling of unavailable models. Integration tests: duplicate hooks, daemon offline, SQLite migration, checkpoint atomicity, successor failure, stale Git state, concurrent handoff, crash recovery, WebSocket reconnect and unauthorized requests. E2E tests: attach project, view live status, search/edit memory, configure 70/80 thresholds, simulate handoff, recover failed handoff, export/delete data, keyboard navigation and responsive layouts. Use mock adapter for deterministic CI; separate opt-in real Claude smoke tests that may consume usage. Never label mock tests as real integration tests.

Acceptance: project attachment survives restart; same logical conversation can contain multiple physical sessions; safe checkpoint is persisted before managed rotation; no duplicate writer or lost uncommitted changes; successor receives bounded relevant memory; native mode accurately exposes manual handoff when necessary; dashboard reflects real backend state; memory retrieval is isolated by project; no secret leakage in test fixtures; unknown telemetry is shown honestly; tests and build pass; `tokenmind doctor` reports real results and detects a deliberately broken hook, stopped daemon and missing database; the status line event counter increases on each prompt; no status is hardcoded; observability and self-test consume zero model tokens; injection budgets and duplicate-injection prevention are enforced; TokenMind overhead is reported separately; inefficiency signals fire on scripted fixtures; automatic mode stays locked until validation gates pass; security-critical tasks are never routed to the light tier; no model call is made to choose a model; escalation happens only on a failed deterministic check and within its limit; per-model tokens and usage are reported separately; no routing benefit is shown without a benchmark. Benchmark retrieval latency, daemon memory and hook overhead on target hardware; publish measured results, not invented guarantees.

## 16. Implementation phases and delivery

1. Capability spike and ADRs: verify current Claude interfaces and billing/auth; document blockers and choose native/managed scope. Specifically verify: model selection for subagents, slash commands and managed sessions, whether any hook can change the model, the user-only hook message field, SessionStart sources (startup, resume, clear, compact), the context-injection field, status-line input fields (including any context occupancy data) and the transcript `usage` format.
2. Monorepo, contracts, SQLite migrations, mock adapter, daemon and project onboarding.
3. React dashboard shell and all functional screens using typed API clients.
4. Native plugin, hooks, status line, MCP, observability, `tokenmind` CLI and doctor (section 8); model-tier agents and native model suggestions (section 11).
5. Memory extraction, FTS5 retrieval, checkpoints and recovery.
6. Managed session orchestration if verified, including programmatic model routing and escalation (section 11); otherwise complete manual handoff and model suggestions and document the limitation.
7. Token ledger, overhead, inefficiency detection, decision engine and self-protection (section 9); validation engine (section 10); analytics, security hardening, tests, packaging and installation/uninstallation.
8. Optional local embeddings and SyntAx integration adapter; keep provider-neutral contracts stable.

Deliver source code, lockfile, `.env.example` without secrets, README, architecture diagrams, API documentation, database migrations, plugin install instructions, macOS setup, test reports and known limitations. Include scripts for dev, build, lint, typecheck, test, e2e, database migration and a production build that bundles and minifies shippable packages (section 17). Provide a mock/demo mode clearly separated from real project data. Do not leave core actions as TODOs or inert UI buttons.

## 17. Component model, packaging and code protection

**Component model.** TokenMind is a plugin plus a local background daemon, not an always-on LLM agent. The parts and their token cost:

| Component | Role | Model tokens | Is it an LLM? |
|---|---|---|---|
| Plugin hooks (Node scripts) | Catch events, record, inject bounded memory — the core engine | 0 beyond injected memory | No |
| Daemon and `tokenmind` CLI | Database, API, monitoring, doctor, dashboard backend | 0 | No |
| MCP server | On-demand memory search and checkpoint tools for the model | Only when the model calls a tool | No |
| Status line script | Live status from recorded state | 0 | No |
| Agents (`tm-light/standard/strong`, memory curator, checkpoint reviewer) | Delegated or on-request work only (sections 7, 11) | Yes, per invocation | Yes |

Do not build the monitoring or orchestration as an LLM agent; that would spend tokens on every turn and defeat the product. Agents run only when a task is delegated to them or the user requests them. One Claude Code plugin manifest can bundle hooks, slash commands, agents and the MCP server together.

**Build strategy.**

- Compile TypeScript, then bundle and minify each shippable package (esbuild or equivalent) as the normal production build. This shrinks and lightly obscures the code with no meaningful runtime cost.
- The React dashboard is always bundled and minified for the browser; no extra step is needed there.
- Keep hook and status-line bundles small and fast: respect the under-100 ms hook latency and under-50 ms status-line targets (sections 8, 15). Do not apply heavy transforms (for example control-flow flattening) to code on the hook path.
- Before shipping bundled output, confirm in Phase 1 that the Claude Code plugin loader accepts bundled/minified JavaScript for hooks, commands, agents and MCP config; if it requires a specific layout, ship that layout.

**Optional stronger obfuscation.** If specific proprietary logic (for example `packages/routing` or the efficiency engine in `packages/metrics`) must be harder to read, apply heavier obfuscation (javascript-obfuscator), V8 bytecode compilation (bytenode), or a native addon (Rust via napi-rs) to that package only — not the whole repository. State plainly that this raises the effort to read the code but does not prevent a determined user from inspecting runtime behaviour; client-side code is never fully protectable.

**Rules that override any obfuscation goal.**

- Obfuscation is not a security control. Never rely on it to protect secrets, tokens, license keys or authentication. Those follow section 13: OS keychain or environment, never embedded in shipped code and never in SQLite.
- Keep source maps for every obfuscated or minified build, stored privately and never shipped to users, so production errors and the audit log remain debuggable.
- Obfuscating a bundled dependency does not remove its licence obligations. Preserve required attribution and licence notices for MIT, Apache and similar open-source packages.
- Shipped artifacts must stay inspectable enough to honour the security and privacy promises: no telemetry or external upload by default (section 13) must remain verifiable.
- Do not obfuscate test code, fixtures or the mock adapter; CI and the validation engine (section 10) run against readable builds.

## 18. Instructions for the coding agent executing this prompt

Start by inspecting the repository and creating `docs/implementation-plan.md`, `docs/capabilities.md` and a concise `CLAUDE.md`. Keep progress in `docs/progress.md` with completed work, pending tasks, modified files and test results. Read only relevant files. Implement in small verified increments; run relevant tests after each phase. Do not repeatedly print full source files. Ask only for decisions that materially block safe implementation, such as authentication or permission changes. Do not install global dependencies or modify user Claude settings without approval. If context grows, create a compact checkpoint and suggest a fresh session; do not assume TokenMind already exists. At the end of each phase report actual implementation, commands executed, test results, unresolved blockers and next steps. Begin with phase 1, then proceed through all feasible phases. Prioritize a working native observer and memory MVP, with zero-token observability (section 8) and honest token measurement (section 9), over unsupported automatic switching. The final product must be usable, not just architecturally impressive.
