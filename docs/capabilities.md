# Claude Code capabilities for TokenMind

Phase 1 capability spike, 2026-12-13. This file is the only place where a platform capability counts as known. Code must not depend on anything not listed here.

**Status legend**

| Mark | Meaning |
|---|---|
| **D** | Documented in the official docs (code.claude.com/docs, read 2026-12-13) |
| **L** | Checked locally on this machine (CLI help output or local file inspection) |
| **R** | Runtime-tested against a real Claude Code session. Pending user approval (it uses real usage) |
| **V** | Verified locally by running Claude Code tooling or TokenMind's own scripts (no model call) |
| **✗** | Not documented or not supported. Do not build on it |
| **?** | Unclear; needs confirmation before use |

## 1. Environment

| Item | Value | Mark |
|---|---|---|
| OS | macOS 14.4.1, arm64 | L |
| Node / npm / pnpm | v24.24.0 / 11.21.3 / 12.29.0 | L |
| git / sqlite3 (system) | 2.53.0 / 3.51.2 | L |
| Claude Code CLI (Homebrew, `/opt/homebrew/bin/claude`) | 2.1.220 | L |
| Claude Code bundled in the desktop app | 2.1.345 | L |
| User status line configured | No (`statusLine` absent from user settings) | L |

Both builds share `~/.claude` (settings, plugins, transcripts). Several documented fields need a build newer than 2.1.220 (section 11), so the CLI should be updated before Phase 4 runtime tests. Updating is the user's decision.

## 2. Hook events TokenMind uses

| Event | Use in TokenMind | Key input fields | Mark |
|---|---|---|---|
| SessionStart | Register session; inject bounded memory; native handoff restore | `source`: startup, resume, clear, compact, fork; `model`; `session_title` | D |
| UserPromptSubmit | Count prompts; optional bounded retrieval (off by default) | `prompt`. Also fires for scheduled tasks, background subagent reports and cross-session messages | D |
| PostToolUse / PostToolUseFailure | File tracking, repeated-read and repeated-failure signals | `tool_name`, `tool_input`, `tool_response`, `tool_use_id`, `duration_ms` | D |
| PreCompact / PostCompact | Checkpoint before compaction; record compaction | `trigger`: manual, auto; `compact_summary` (Post) | D |
| Stop | Safe-boundary evaluation | `stop_hook_active`, `last_assistant_message`, `background_tasks` | D |
| SessionEnd | Finalize session | `reason`: clear, resume, logout, prompt_input_exit, other. Default timeout 1.5 s | D |
| SubagentStart / SubagentStop | Attribute delegated work and its usage | `agent_id`, `agent_type` | D |
| PreModelSwitch / PostModelSwitch | Record model switches for cache-impact metrics (§11) | Pre can block a switch. **`claude plugin validate` in 2.1.220 rejects `PostModelSwitch` as an invalid key**; 2.1.345 accepts it. Left out of the plugin until 2.1.220 is no longer supported | D, V |

Common input on every hook: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `permission_mode`, `prompt_id` (after first input), `agent_id`/`agent_type` inside subagents. **D**

## 3. Hook output: what reaches the model

| Behaviour | Fact | Mark |
|---|---|---|
| Plain stdout on exit 0 | **Added to model context** for SessionStart, UserPromptSubmit, UserPromptExpansion, PostModelSwitch. Ignored by the model elsewhere | D |
| `systemMessage` | "A warning shown to the user"; the docs do not say it enters model context. Treated as user-only until runtime-tested | D, R pending |
| `hookSpecificOutput.additionalContext` | Inserted into the conversation (wrapped as a system reminder). Available on SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop, PostModelSwitch | D |
| `continue: false` | Ends the current turn; does not clear context or start a session | D |
| `suppressOutput` | Documented as having no effect | D |
| Exit 2 | Blocking error where the event can block; SessionStart cannot be blocked | D |
| `async: true` (command hooks) | Runs in background, cannot block or return decisions | D |
| Default timeouts | command hooks 600 s; UserPromptSubmit 30 s; SessionEnd 1.5 s; per-handler `timeout` in seconds | D |

**Design consequences**

- Hooks never print plain text. Every handler prints JSON or nothing, so no accidental tokens enter context.
- Observational hooks (PostToolUse, PostToolUseFailure, SubagentStop) run with `async: true`.
- TokenMind sets its own short timeouts (target under 100 ms work, hard timeout a few seconds) rather than relying on the 600 s default.
- Startup confirmation uses `systemMessage`. Phase 4 must confirm by runtime test that it does not add to model context (compare transcript usage with and without it).

**Hook client latency (Phase 4, measured, V).** `scripts/hook.mjs` on Node 24.24, macOS arm64, 30 runs each against a local daemon: bare Node start-up p50 25 ms / p95 27 ms; hook client p50 55-56 ms, p95 59-72 ms (SessionStart, PostToolUse, UserPromptSubmit). The first version used `fetch` and measured p95 116 ms; loading `fetch` (undici) costs ~30 ms, so the client uses `node:http`. With the daemon stopped, SessionStart prints its fail-open `systemMessage` and exits 0. The stored `handlerLatencyMs` is the client's own run time plus daemon time. Open question 3 is answered: Node is fast enough, no HTTP hook type or snapshot needed.

## 4. What hooks cannot do

| Capability | Status |
|---|---|
| Change the session's model | ✗ (PreModelSwitch can only block a switch) |
| Start a new session or clear context | ✗ |
| Open or switch native Desktop / VS Code tabs | ✗ |

This confirms §2 and §11 of the master prompt: native mode suggests; only managed mode acts.

## 5. Plugin structure

| Item | Fact | Mark |
|---|---|---|
| Manifest | `.claude-plugin/plugin.json`; only `name` (kebab-case) is required | D |
| Components | `skills/<name>/SKILL.md`, `commands/*.md`, `agents/*.md`, `hooks/hooks.json`, `.mcp.json`, `bin/` (added to the Bash tool's PATH) | D |
| Variables | `${CLAUDE_PLUGIN_ROOT}` (changes on update), `${CLAUDE_PLUGIN_DATA}` (`~/.claude/plugins/data/<id>/`, survives updates), `${CLAUDE_PROJECT_DIR}` | D |
| CLAUDE.md inside a plugin | Not loaded | D |
| Plugin ships a status line | ✗ Not documented. Only the user/project `statusLine` setting exists | D |
| Plugin subagents | `model` allowed; `permissionMode`, `hooks`, `mcpServers` ignored for security | D |
| CLI: install, enable, disable, uninstall, update, validate, list, details, eval, tag | Present in 2.1.220 | L |
| `claude plugin details` | Shows component inventory and **projected token cost**; useful for `doctor` | L |
| `claude plugin validate <path>` | Validates manifests; use in CI and `doctor`. TokenMind's plugin passes on 2.1.345 (and on 2.1.220, which ignores the UI module). Since 0.2.0 it has no `bin/`, so the upload warning is gone. 2.1.345 warns that claude.ai refuses plugins with files in `bin/` (Claude Code still loads them) and asks for `network.hosts` in plugin.json; 2.1.220 reports `network` as an unknown field it ignores | V |
| `claude plugin list --json` | Entries carry `id`, `version`, `scope`, `enabled`, `installPath`, `errors`; read by `tokenmind doctor` | D, V |
| YAML frontmatter | A colon followed by a space inside an unquoted value breaks parsing, and the command or agent then loads with **no metadata**. TokenMind quotes every `description` | V |
| `claude --plugin-dir <path>` | Loads a plugin for one session without installing; used for development and tests | L |

## 5a. Mods (function-hook plugins), used by the plugin's UI module (`hooks/register.tsx`)

| Item | Fact | Mark |
|---|---|---|
| Format | `hooks/hooks.json` = `{ "modules": ["./register.tsx"] }`; the module exports `register(on)`; JSX is built against `h`, with elements from `$.ui.resolve(e)` | D, V |
| Version support | 2.1.220's validator rejects a mod (`hooks: Invalid input: expected record`). 2.1.345 validates it and runs `claude plugin test` on it. A marketplace that lists a mod still validates on 2.1.220, but installing the mod there would fail | V |
| UI surfaces | Pane (`$.ui.open`; `placement: 'widget'` on the desktop app), `AbovePrompt` band, `$.ui.toast`, `CommandOutput` render site, `StatusLine` render site (terminal) | D, V (in tests) |
| Commands that cost nothing | A `command.run` answer with `isTextDisplayOnly: true` is shown to the person only and goes into no model request | D |
| Context from Claude Code | `$.session.usage()` gives `context {window, tokens?, percent?}`, rate limits and `cost.usd` (an estimate); `session.measure` streams changes. No status line is needed | D, V (in tests) |
| Network | `$.http.fetch` goes through the host and reaches `127.0.0.1`; no hosts are declared in the manifest | D, V (in tests, mocked) |
| State contract | `types/index.d.ts` must be self-contained (no `import`), and `atom` references need literal `plugin`/`key` | V |
| Desktop app sessions | The desktop app starts Code sessions through the SDK (its log: "plugins go to Claude Code over stdin (initialize request)"), so `session.start` arrives with `isInteractive: false` and `surface: null`; the app joins later through `session.attach` (`surface: 'desktop'`). A mod that only goes live on an interactive start shows nothing there. `tokenmind-ui` goes live on `session.attach` | V |
| Installed plugins in the desktop app | Plugins installed with `claude plugin install` (user scope) are "left to the CLI's own loader" by the desktop app and load in its sessions; the main plugin's hooks and MCP tools worked there on first try | V |
| One plugin with both kinds of hooks | `hooks.json` may hold the classic `hooks` and `"modules"` together: 2.1.345 validates and tests it. 2.1.220's validator passes it too, ignoring `modules`; a 2.1.220 session was not run. TokenMind ships one plugin this way (ADR 0008) | V |
| Minimum version | `plugin.json` `"engines": { "claude-code": ">=2.1.345" }`: honoured from 2.1.323 (install and update pick a fitting version); 2.1.220 reports it as an unknown field it ignores | D, V (validator) |
| Running programs from a mod | `$.process.run(argv, { env, timeoutMs })` runs a command with no shell; `env` is added to the host's. The zero-token `/tokenmind-…` commands run the TokenMind CLI this way | D, V (in tests) |
| Pictures in a mod | `Image` takes `{ png: base64 }` (at most 2 MiB) with `columns`, `rows`, `alt`. The desktop app draws it, keeping its aspect; the terminal draws it only in kitty, Ghostty or iTerm2 3.5+, otherwise the `alt`. TokenMind draws its logo on the desktop only, and a `◆` mark elsewhere | D, V (in tests) |
| Plugin icon | `.claude-plugin/icon.png` (or `icon` in plugin.json): square PNG or JPEG, 512-2048 px, under 2 MB; no SVG or WebP | D, V (validator) |
| The app's left sidebar | No plugin API adds items to the desktop app's own navigation (searched the 2.1.345 API types for sidebar and navigation). A pane or widget is the closest place, and the person moves the widget | D |
| Places that open a panel | `/tokenmind`, a `Button` in the `AbovePrompt` band, and a row in the desktop app's right-click menu (`ui.render` on `ContextMenu`). The desktop shows an open pane as a "Plugin · <name>" tab. No API adds a button to the app's top bar (beside Share) or its left sidebar: the 2.1.345 types name no such place | D, V (in tests) |
| Tool answers in hook input | Claude Code's Read answer is the same for an unchanged file read again with the same range, and differs once the file changes (measured: two reads of one file gave one hash; three reads of a re-rendered PNG gave three). TokenMind keeps only its hash (`tool_response_sha256`) to count unchanged re-reads | V |
| Context as the app shows it | `$.session.usage({ breakdown: 'summary' })` returns Claude Code's own breakdown, a local estimate that sends no request: categories with tokens and theme colour, and `percentage` of `rawMaxTokens`, the auto-compact window. The plain `context.percent` is over the model's whole window. Measured in the desktop app: 20% of 1M plain, against 51% of 400K in the app's Context panel. TokenMind uses the breakdown, so the two agree | D, V (desktop screenshot vs panel) |
| Start or swap a session from a mod | `$.session.load` swaps the conversation between turns, the way `/resume`, `/clear` or `/branch` does. It rejects outside the terminal, so not in the desktop app. `$.session.compact({ instructions })` compacts like `/compact`, between turns (it rejects while a turn runs; no surface limit is documented), with trigger `plugin`. TokenMind's optional auto compact uses it (setting `autoCompact`). No mod API creates a new session in the desktop app's sidebar (types 2.1.345, `session.load` and `session.compact` docs) | D, V (in tests); live run open |
| A mod starts a turn | `$.prompt.submit({ text })` starts a turn of its own once the session is idle (`wait: false` enters the running turn instead). The model reads it framed as "The <plugin> plugin sent a message", origin `{ kind: 'plugin', name }`, unless `asUser`. With `consent` (the person's own press, typed command or `$.ui.ask` answer) the turn counts as theirs. Spike 2026-12-14 (headless `claude -p`, 2.1.345, `--plugin-dir`): a `turn.complete` hook's submit entered a second turn with origin `plugin`, `prompt.submit` hooks heard it, and `$.session.waitUntil` kept the headless run alive until it finished. The model's answer was not seen there (that run's login had expired). Desktop app, 2026-12-14, from a `/tm-spike` command (surface `desktop`): the submitted turn showed as "The tm-spike plugin sent a message", the model answered it as asked (`SPIKE-DESKTOP-OK`), and `turn.complete` carried that answer with reason `answer` | D, V (headless engine; desktop app with a model answer) |
| A mod starts a subagent | `$.agent.spawn({ prompt, description, subagentType, model })` resolves `{ model, agentId }` and the agent's loop runs (its `turn.complete` carries `agentId`). Same spike: `general-purpose` on `haiku` started and completed a loop; its answer was not seen there for the same login reason. Desktop app, same `/tm-spike` run: a haiku subagent started and answered as asked (`SPIKE-AGENT-OK`). Its final report reached the main conversation as a hand-back message that starts a turn of its own, so each spawned agent costs one main turn when it reports. `parentAgentId` + `subagentType: 'fork'` forks an agent | D, V (headless engine; desktop app with a model answer) |
| A mod rewrites what the model reads | `prompt.submit`: `next({ ...e, text })` sends a rewritten prompt. `tool.call`: `next({ ...e, command })` rewrites a tool's arguments before it runs, and a hook may answer its own `result` after `next`, which core maps for the model and records as the tool's result. `prompt.mention` can refuse an `@file` read. `$.session.redact(text)` masks credentials by the engine's log rules (best effort, not personal data). Secret Shield (ADR 0011) depends on these. Live run on 2026-12-14 in the desktop app, auto mode, with the `tm-shield-spike` mod and a fake `TMSECRET-…` value. Results: the model read only the rewritten prompt, which held a placeholder and not the value; `$.session.redact` did not mask the fake value; **a Bash call whose input a hook rewrote is refused in auto mode** ("the auto mode classifier gave no verdict … a hook changed this call's input after auto mode reviewed it"), so nothing ran; that error text carried the rewritten input, and a `{ deny }` with the masked text kept the value from the model; on an error, a hook's own `result` must not be a string, because the output schema refuses it. The cold-cache hint (plugin 0.4.5) reads the main loop's `turn.step` result `usage`: `ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens` give the cache lifetime, and it is timed from before `next`. It is checked by `claude plugin test` only, not yet live. Shortening long Bash output (plugin 0.4.4) answers a successful call's own `result` with a shorter `stdout` after `next`; it is checked by `claude plugin test` only, not yet live | D, V (prompt rewrite, error masking); input rewrite refused in auto mode |
| Secret Shield, built | Live 2026-12-14 (spike): the transcript row of a masked paste stored the placeholder, not the value. Plugin tests cover a masked prompt, masked Bash output with the service's numbers, a refused Write and Bash that hold a placeholder, session-only numbers without the service, and the shield off. Not yet run live: a masked success `result` (only the error path was seen), `prompt.attachment` on an `@file`, whether settings hooks read the masked prompt, the Keychain on first use | D, V (in tests); live checks open |
| A mod messages another session | `$.session.send({ to: { sessionId } \| { agentId }, text })` delivers as a peer's message; resolves once queued | D |
| Public plugin directory | Submitted at claude.ai/directory/manage from a github.com repository, public before publishing. It needs a paid plan, a license, a README of 40+ words, a privacy policy and a support contact. Each non-image plugin file must be under 256 KiB; bundled or minified code, binaries and lockfile installs are held for a reviewer. `claude plugin validate --strict` is the local check; a security scan and a policy review follow (claude.com/docs/plugins/submit.md, pre-submission-checklist.md) | D, V (validate --strict) |
| Real-session load of the mod | First try (0.1.0) drew nothing in the desktop app because of the SDK start above; fixed in 0.1.1: the band, the widget and the `/tokenmind-check` card show in the desktop app, with live context % from Claude Code | V |

## 6. Slash commands and skills

| Item | Fact | Mark |
|---|---|---|
| Namespacing | `/<plugin>:<skill-or-command>`, e.g. `/tokenmind:status` | D |
| Frontmatter | `model`, `allowed-tools`, `disable-model-invocation`, `user-invocable`, `argument-hint`, `context: fork`, `agent` | D |
| Run a script and show output with no model turn | ✗ Not documented. `!` shell injection still feeds a model turn | D |

**Consequence:** every `/tokenmind:*` command costs tokens. Zero-token access is the `tokenmind` terminal CLI, the dashboard and the status line (§8, §10). Slash commands stay few and compact.

## 7. Subagents and models

| Item | Fact | Mark |
|---|---|---|
| `model` values | `haiku`, `sonnet`, `opus`, `fable`, a full model ID, or `inherit` | D |
| Resolution order | invocation parameter → agent definition → `CLAUDE_CODE_SUBAGENT_MODEL` → main session model | D |
| Plugin agents may set `model` | Yes (not in the ignored list) | D |
| `/model` mid-session | Works; local transcript shows two models in one session | L |

## 8. Status line

| Item | Fact | Mark |
|---|---|---|
| Configuration | User/project setting `statusLine: {type: "command", command, padding, refreshInterval}` | D |
| Input on stdin | `session_id`, `transcript_path`, `cwd`, `model {id, display_name}`, `workspace {...}`, `version`, `cost {...}`, `context_window {total_input_tokens, total_output_tokens, context_window_size, used_percentage, remaining_percentage, current_usage {input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens}}`, `exceeds_200k_tokens`, `rate_limits {five_hour, seven_day, spend_limit}` (subscribers, after first response), `prompt_cache` (2.1.251+) | D |
| `used_percentage` meaning | Percent of the auto-compact window; meaning changed in 2.1.336 (earlier: percent of `context_window_size`) | D |
| Refresh | Session start, after each assistant message, after `/compact`, on permission-mode change, on `refreshInterval`; debounced 300 ms | D |
| Timeout | ✗ Not documented | — |
| TokenMind script timing (V) | 57 ms end to end with Node start-up 25 ms, so ~33 ms of TokenMind work (target 50 ms). Daemon call capped at 300 ms; a composed user command at 1.5 s | V |
| Rendered in the desktop app's Code tab | ? Unknown. Must be tested; the desktop app is the user's main client | ? |

**Consequences**

- The status line is the best documented source of **context occupancy** and the only documented source of **subscription rate-limit usage** (`rate_limits`). TokenMind may show these, labeled as reported by Claude Code. Nothing else about quota may be shown.
- TokenMind stores the raw fields plus the Claude Code `version`, and computes occupancy itself from `current_usage` and `context_window_size`, so the 2.1.336 meaning change does not corrupt history.
- The TokenMind status-line command does two jobs: render one line, and forward the stdin snapshot to the daemon (loopback, fire-and-forget, short timeout). This costs zero model tokens.
- Installing it means changing the user's settings: only with explicit approval, and composed with any existing status line.
- If the desktop app does not run the status line, context telemetry there falls back to OTel or the transcript (section 9), and the UI shows the lower telemetry quality.

## 9. Token usage sources

| Source | Documented | Data | Setup | Plan |
|---|---|---|---|---|
| Status line `context_window.current_usage` | Yes | Last response's input, output, cache creation, cache read; window size | User settings change (approval) | Primary for context occupancy |
| OpenTelemetry `claude_code.api_request` events and `claude_code.token.usage` metric | Yes | Per request: model, input, output, cache read, cache creation, cost, duration, `request_id`; attribution to agent, skill, plugin, MCP | `CLAUDE_CODE_ENABLE_TELEMETRY=1` plus OTLP exporter env vars pointed at the daemon on loopback (approval) | Primary for the token ledger when enabled |
| `claude -p --output-format json` | Yes | `usage`, `total_cost_usd` per run | None | Managed mode and benchmarks |
| Transcript JSONL `message.usage` | **No: the docs call the format internal and subject to change** | Per message, including cache split and thinking tokens; one message spans several lines | None | Fallback only, labeled "undocumented source" (ADR 0002). Used by `tokenmind ledger` |
| Transcript records of the fixed load: `api-request-shape` (system prompt and tool definitions), `deferred_tools_delta`, `mcp_instructions_delta`, `skill_listing`, `agent_listing_delta`, `instructions` attachments | **No: observed in 2.1.345 and 2.1.347 transcripts, not documented** | What each request carries before the conversation, by connector, MCP server and plugin; listed again after each compaction | None | `tokenmind floor`, labeled "undocumented source" and chars/4; unknown when absent |

OTel events carry identity attributes (`user.email`, `user.account_uuid`, `organization.id`). The daemon's OTLP receiver must drop them on ingest and never store them.

## 10. Agent SDK and managed mode

| Item | Fact | Mark |
|---|---|---|
| Package | `@anthropic-ai/claude-agent-sdk` (TypeScript), Node 18.14+ | D |
| Model per query | `options.model`; `setModel()` on a streaming query; `fallbackModel` | D |
| Fresh / resume / fork | no resume option / `resume: "<id>"` / `forkSession: true`; `continue: true` for most recent | D |
| SDK hooks | `options.hooks` callbacks; settings hooks also run unless `settingSources: []` | D |
| Authentication | `ANTHROPIC_API_KEY`, Bedrock, Vertex, Foundry, Claude Platform on AWS | D |
| Subscription (Pro/Max) login in a distributed product | **Not allowed without Anthropic approval.** The docs: "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK." | D |
| Personal, non-distributed use with a subscription login | ? Not stated | ? |
| CLI `-p`, `--model`, `--resume`, `--session-id`, `--fork-session`, `--output-format stream-json`, `--include-hook-events`, `--max-budget-usd`, `--bare` | Present in 2.1.220 | L |

**Consequence:** managed mode, as a TokenMind feature, must use API-key (or cloud provider) authentication with its own billing, disclosed before it is enabled. It cannot be sold or shipped as a way to use a Pro/Max subscription. Native mode works with whatever login the user already has in Claude Code, because Claude Code itself does the work. See ADR 0003.

## 11. `/clear` and `/compact`

| Action | Hooks fired | Mark |
|---|---|---|
| `/clear` | SessionEnd (`reason: clear`), then SessionStart (`source: clear`) in a new session with empty context. The old session stays resumable | D |
| `/clear` in headless `claude -p --input-format stream-json` (2.1.345) | Accepted as a user message: SessionEnd (`reason: clear`), then SessionStart (`source: clear`) about 70 ms later with a new session id. The SessionStart hook's `additionalContext` (the continuation packet) is accepted with exit 0. Whether the model then reads it is not checked yet (that binary's sign-in had expired) | V |
| `/compact [instructions]` | PreCompact (`trigger: manual`), SessionStart (`source: compact`, its output added to the compacted context), PostCompact (`compact_summary`) | D |
| Auto-compaction | PreCompact / PostCompact with `trigger: auto` | D |
| Hook-added context after compaction | Summarized away unless a SessionStart `compact` hook re-injects it | D |
| Auto-compaction in the desktop app (Code tab, 2.1.345) | The SessionStart `compact` hook's `additionalContext` reached the model in the compacted context: TokenMind's `kind="compaction"` packet, with the current git head, changed files and recent test results, was there on the next turn | V |

**Consequence:** the native handoff in §5 of the master prompt works on documented behaviour: TokenMind prepares the checkpoint, the user runs `/clear`, and the SessionStart `clear` hook injects the continuation packet. The new session id is linked to the old one through the pending checkpoint (same `cwd`, short time window, one-time claim). See ADR 0004.

## 12. Version gates

Fields needing a newer build than the CLI's 2.1.220 (from the docs): status line `prompt_cache` (2.1.251), `rate_limits.spend_limit` (2.1.251 / 2.1.284), `used_percentage` meaning change (2.1.336), SessionStart `fork` source and `session_title` / `scratchpad_dir` (later releases), `--plugin-dir` with a folder of plugins (2.1.265), `plugin install/enable/disable --json` (2.1.268), MCP checks in `plugin validate` (2.1.281). TokenMind feature-detects fields at runtime and never assumes them from the version number alone.

## 13. Open questions

1. Does the desktop app (2.1.345) run and display the user's `statusLine`? Test in Phase 4.
2. Does `systemMessage` stay out of model context? Runtime test in Phase 4.
3. ~~Is the hook latency target reachable with Node startup for every hook?~~ Yes: p95 59-72 ms with `node:http` (section 3).
4. Can managed mode ever use the user's own subscription for personal use? Not stated; treated as **no** until Anthropic says otherwise.
5. The desktop app's Code tab may not expose `/clear` the same way as the CLI. Test the native handoff in both clients.
6. ~~Does the `tokenmind-ui` widget show in the desktop app's Code tab, and does `CommandOutput` draw the check card there?~~ Yes, from 0.1.1.
7. TaskCreate task ids: the checkpoint assumes Claude Code numbers them 1, 2, 3 in creation order, as TaskUpdate's `taskId` refers to them. Check in a live session.

## 14. Sources

hooks: https://code.claude.com/docs/en/hooks · hooks guide: https://code.claude.com/docs/en/hooks-guide · plugins: https://code.claude.com/docs/en/plugins/overview, /plugins/manifest-reference, /plugins/components, /plugins/cli-reference · skills and commands: https://code.claude.com/docs/en/skills, /slash-commands · subagents: https://code.claude.com/docs/en/sub-agents · status line: https://code.claude.com/docs/en/statusline · sessions: https://code.claude.com/docs/en/sessions · context window: https://code.claude.com/docs/en/context-window · monitoring: https://code.claude.com/docs/en/monitoring-usage · Agent SDK: https://code.claude.com/docs/en/agent-sdk/overview, /agent-sdk/quickstart, /agent-sdk/typescript, /agent-sdk/sessions · CLI: https://code.claude.com/docs/en/cli-reference, /headless
