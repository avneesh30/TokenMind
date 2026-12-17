# Progress

## Phase 1: Capability spike and ADRs (complete, 2026-12-13)

**Done**
- Checked the local toolchain and both Claude Code builds (CLI 2.1.220, desktop app 2.1.345).
- Read the official docs for hooks, plugins, skills, subagents, status line, sessions, monitoring, Agent SDK and CLI.
- Inspected local transcript structure (field names and counts only, no content) and user settings keys.
- Checked CLI flags and plugin subcommands on 2.1.220.
- Wrote `docs/capabilities.md`, ADRs 0001–0005, `docs/implementation-plan.md`, `CLAUDE.md` (git-ignored), `.gitignore`.

**Key findings**
- Native `/clear` handoff is possible on documented behaviour (SessionStart `source: clear`).
- Plain hook stdout on SessionStart / UserPromptSubmit enters model context; hooks must print JSON or nothing.
- No hook can change the model, clear context or start a session.
- Slash commands always cost a model turn; zero-token access is the CLI, dashboard and status line.
- Status line provides context usage and, for subscribers, rate limits; a plugin cannot install a status line by itself.
- Transcript format is officially internal; usage repeats across lines (75 lines → 32 messages in the sample).
- Agent SDK products may not offer claude.ai (Pro/Max) login without approval; managed mode is API-key only.

**Commands run**
`node/npm/pnpm/git/sqlite3/claude --version`, `claude --help`, `claude plugin --help`, read-only inspection scripts over `~/.claude` (keys and counts only).

**Tests**
None yet; Phase 1 produces no code.

**Blockers / open questions**
See `docs/capabilities.md` §13 and the approval list at the end of `docs/implementation-plan.md`.

**Next**
Phase 2: monorepo, contracts, storage, daemon, onboarding, first `tokenmind doctor`.

## Phase 2: Monorepo, contracts, storage, daemon, onboarding (complete, 2026-12-13)

**Built**
- pnpm workspace, TypeScript 6 strict (runs directly on Node 24), ESLint, Vitest.
- `packages/contracts`: Zod schemas for hook inputs (documented fields, unknown fields passed through), hook envelope, settings with §5/§9/§11 defaults, checkpoint (§6), states, API DTOs, WebSocket envelope.
- `packages/core`: handoff state machine (§5), deterministic context policy (thresholds, hysteresis, cooldown, minimum work, rotation limit; no action on unknown telemetry, no auto handoff on estimates), layered settings, secret redaction, workspace identity (realpath, Git root, worktrees, rename-safe fingerprint, non-Git), data directory with owner-only token and lock file, daemon HTTP client.
- `packages/storage`: `node:sqlite` with WAL and foreign keys; migration v1 with all §13 tables plus state transitions; FTS5 with sync triggers; project-scoped repositories for projects, conversations, sessions (idempotent registration and transitions), events (dedupe by id and content, cursor paging), settings, leases, memory.
- `packages/adapters`: provider-neutral interface with capability flags and typed `unsupported_operation` errors; native Claude Code observer (control operations unsupported by design); deterministic mock.
- `apps/daemon`: Fastify on 127.0.0.1; bearer token on every route except health; loopback Host check (DNS rebinding); Origin allow-list; no CORS; strict security headers; structured errors with correlation ids; hook ingest that attaches projects and registers sessions, stores metadata only (prompt text, tool responses and file contents are kept as length and hash unless transcript indexing is enabled), and redacts everything; projects (attach, rename, detach, delete with confirmation), conversations, sessions, settings, events, status, capabilities; WebSocket with single-use tickets and gap-free cursor replay.
- `packages/diagnostics` and `apps/cli`: `tokenmind status | doctor | daemon start/stop/status/restart | attach | projects | db migrate`, with `--json`. Doctor runs 14 checks; plugin, hooks, status line and context telemetry are reported as skipped, not passed.

**Tests:** 93 passing in 17 files (unit, API via inject, WebSocket over a real socket, and a real-process integration test of CLI + daemon + SQLite). Typecheck and lint clean.

**Commands run:** `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm test`.

**Decisions:** ADR 0001 updated (`node:sqlite`, no build step, TypeScript 6).

**Not done in this phase (by plan):** checkpoint creation and `/clear` claim (Phase 5); hook client and plugin (Phase 4); dashboard (Phase 3); doctor results are not yet stored in `health_checks` (Phase 4, with the Integrations screen).

**Next:** Phase 3, the React dashboard.

## Phase 3: Dashboard (complete, 2026-12-13)

**Built**
- `apps/dashboard`: React 19, Vite 8, Tailwind 4, TanStack Query, Lucide. IDE-style layout from §12: 220px sidebar, toolbar (project selector, native-mode badge, context indicator, live connection state, theme), 320px detail drawer, collapsing sidebar and full-width drawer on narrow screens. Light and dark themes (system default), 13px body, 6px radius, no gradients.
- All ten screens on real endpoints: Overview, Projects (attach, rename, export, detach, re-attach, delete with typed confirmation), Sessions (conversation → physical sessions, drawer with handoff chain and events), Memory (table, filters, search with startup-budget injection preview, edit, pin, invalidate, delete, export, reindex, opt-in indexing toggles), Tasks and recovery, Activity (live stream, activity/errors/audit tabs, filters, event drawer), Models (registry, strategy, never-downgrade list with a warning when shortened, agent tiers), Analytics (measured event and session counts; tokens, overhead and savings shown as not available rather than estimated), Integrations (doctor run and stored results, hook health, capabilities, validation gates locked, other providers unavailable), Settings (global and per-project, 70/80 validation, persisted, reset, export).
- Every screen has loading, empty, disconnected, permission-denied and error states. Actions that need Phase 5 (checkpoint now, request handoff, pause, continuation prompt) are disabled with the reason; nothing claims success before the daemon confirms.
- Live updates over one WebSocket: single-use ticket, resubscribe from the last cursor after a drop, batched query refresh.
- Daemon: serves the built dashboard with a strict CSP; one-time sign-in code → HttpOnly SameSite=Strict cookie (ADR 0006); new endpoints for memory CRUD/search/reindex, tasks, checkpoints, models, analytics, diagnostics run + latest (stored in `health_checks`), project export, settings reset, newest-first events. Settings gained `routing.neverDowngrade` and `routing.agentTiers` (§11 defaults). Hook counts now exclude TokenMind's own system events.
- CLI: `tokenmind dashboard [--print] [--dev]`, `tokenmind demo start|stop|dashboard` (separate data directory with a `DEMO` marker, seeded only through the public API).

**Tests:** Vitest 111 passing in 18 files (new: sign-in, cookie writes need Origin, memory API and isolation, analytics refuses invented numbers, export, settings reset, diagnostics storage, static serving and CSP, code and session expiry, CLI dashboard link with and without a build, demo isolation). Playwright 12 passing in local Chrome: sign-in once-only, every screen without console or CSP errors, live update without reload, projects lifecycle, memory lifecycle with budget preview, 70/80 validation and persistence, keyboard navigation, phone layout without overflow, theme, disconnected state.

**Bugs found by the new tests and fixed:** settings opened on the global tab after a reload while the project list was loading; the reset confirmation sat inside the settings form (nested forms), so its button never reached the daemon; long paths overflowed on phones.

**Commands run:** `pnpm install`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm exec playwright test`; live check of every screen in demo mode (desktop, phone, dark).

**Decisions:** ADR 0006 (dashboard sign-in and serving).

**Not done (by plan):** notifications in the toolbar (no notification source until Phase 4 health monitoring); routing decisions, usage by model and token analytics wait for their data sources (Phases 4 to 7).

**Next:** Phase 4, the native Claude Code plugin and observability. It needs approval before installing the plugin or changing any Claude Code setting.

## Phase 4: Native plugin and observability (built and verified locally, 2026-12-13)

**Built**
- `plugins/claude-code`: manifest, `hooks/hooks.json` with 10 events, `.mcp.json`, 7 commands, 4 agents, `bin/tokenmind`. Passes `claude plugin validate` on 2.1.220 and 2.1.345.
- Hook client `scripts/hook.mjs` (only `node:*` imports): posts every event to the daemon and exits 0 in every case. It prints JSON or nothing; SessionStart shows one user-only line built from recorded data. Only SessionStart and SessionEnd wait for the daemon; the rest are `async`. Errors go to a bounded log. Latency is p95 59-72 ms including Node's 25 ms start-up, after switching from `fetch` (p95 116 ms) to `node:http`.
- Status line `scripts/statusline.mjs`: the daemon records the snapshot (schema v2: reported percent, rate limits, de-duplicated by fingerprint) and renders `TokenMind | project | #n | ctx x%/80% | ev n · age | native`. It shows `disconnected` without the daemon. About 30 ms of TokenMind work (target 50). `tokenmind statusline install|uninstall|status` shows the change and writes only with `--yes`: it backs up the file first, changes only `statusLine`, keeps the user's own line, and restores on uninstall.
- Context telemetry: occupancy is computed from `current_usage` over the window size. It is `stale` when events continue past the sample, and `unknown` with a reason otherwise. It appears in the status API, the `tokenmind context` command, the MCP `get_project_context` tool and the dashboard (context bar and header badge).
- MCP server `scripts/mcp.mjs` (stdio JSON-RPC, no dependencies) with four tools:
  - `search_memory`, `get_project_context` and `list_sessions` are scoped to the project of the working folder and capped at 8,000 characters.
  - `record_decision` redacts secrets, stores confidence 0.6 and never pins.
  - `get_checkpoint` and `save_checkpoint` wait for Phase 5.
- New daemon endpoints: telemetry/statusline, session context, project resolve, project context, memory decisions. SessionStart ingest returns `hookOutput`, and the stored handler latency includes the client's own run time. New setting `startupMessage`.
- New CLI commands: `context`, `sessions`, `logs`, `memory search`, `statusline`.
- `tokenmind doctor` runs 20 checks, following the §8 table:
  - Plugin installed: `claude plugin list --json`.
  - Hooks registered: compared with the manifest.
  - Hooks reachable: each hook type has a recorded event.
  - Hook client errors.
  - FTS sync: count plus FTS5 integrity check, through a plain connection so doctor never migrates the user's database.
  - Retrieval and project isolation: an in-memory fixture.
  - Status line: settings read-only, plus a timed probe.
  - Context telemetry.
  - Versions against the tested matrix.
  - The checkpoint engine is skipped until Phase 5.

**Tests:** Vitest 146 passing in 22 files. New tests cover:
- the hook client as a real process (JSON-only output, fail-open with no daemon, invalid input, latency stored)
- the status line (known session, disconnected, bad input)
- the MCP server over stdio
- the manifest rules (known events, async except SessionStart/SessionEnd, commands state their token cost, agent tiers)
- data-dir parity between plugin and daemon
- the installer (compose, indentation, backup, restore, invalid JSON, a concurrent change)
- doctor plugin checks with a fake `claude`
- telemetry API, startup message, decisions redaction, project resolve, schema v1→v2 upgrade

Playwright: 12 passing.

**Live run (fresh home, no Claude involved):** all 10 events went through the real hook client. Status line install, run and uninstall used a temporary settings file. MCP tools and `doctor` ran: 17 pass, 1 warn (plugin not installed), 2 skip. Your real `~/.claude/settings.json`, plugins and data folder were only read, never written.

**Found and fixed:**
- Unquoted `description: …: …` frontmatter made commands and agents load with no metadata.
- `PostModelSwitch` is rejected by 2.1.220's validator, so it was removed.
- The MCP server exited before answering requests still in flight when stdin closed.
- The integration and e2e tests read the real `claude` CLI and settings; they now point doctor at fixtures.

**Commands run:** clean `pnpm install`, `pnpm typecheck` (now also checks the plugin scripts), `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm exec playwright test`, `claude plugin validate` on both builds, latency benchmark, live dashboard check.

**Decisions:** ADR 0007 (hook client, status line, MCP server).

**Not done (needs your approval, plan step 6):** installing the plugin; installing the status line in your real settings; runtime tests in real Claude sessions:
1. `systemMessage` stays out of model context.
2. The status line shows in the desktop app.
3. `/clear` fires SessionEnd then SessionStart.

Until those run, the related rows in `docs/capabilities.md` stay D or V, not R.

**Follow-up, README guide:**
- The README is now a full step-by-step guide: install, connecting Claude Code, checking that it works, every dashboard screen with a screenshot, command reference, token costs, troubleshooting, and uninstall.
- Screenshots come from demo data with `pnpm docs:screenshots`. The demo now includes one status-line sample, so the context bar is visible.
- A local marketplace (`.claude-plugin/marketplace.json`, validated on both builds) allows a permanent install with `claude plugin install tokenmind@tokenmind-local`. This install path has not been run yet.
- `pnpm -C <TokenMind> tokenmind …` now uses the folder you call it from (`INIT_CWD`) for `attach`, `context`, `sessions`, `logs` and `memory`.
- The Integrations screen shows the status line check and the MCP server, and the stale "Phase 4" notes are gone.
- Every README step was followed on a temporary home. Vitest 146/146, Playwright 12/12.

**Next:** Phase 4 runtime tests after approval, then Phase 5 (memory, checkpoints, `/clear` handoff).

**Follow-up, TokenMind inside Claude Code (`plugins/tokenmind-ui`):**
- New companion plugin, a mod (function hooks) for Claude Code 2.1.345 or newer. It adds:
  - A panel: a widget on the desktop app, and `/tokenmind`.
  - A band above the prompt.
  - Startup and efficiency toasts.
  - `/tokenmind-check`, drawn as a card.
  - No model calls, and no text enters the model context: both commands use `isTextDisplayOnly`.
- Where the data comes from:
  - Context comes from Claude Code itself (`$.session.usage()`, `session.measure`), so the panel needs no status line.
  - Project, session, memory, thresholds and efficiency come from a new daemon route, `GET /api/v1/ui/session?cwd=&claudeSessionId=`.
  - The efficiency counts come from recorded hook events: repeated `Read` file paths and `PostToolUseFailure`.
- Nothing is invented:
  - Context is `unknown` before the first reply.
  - Memory says "none injected (Phase 5)".
  - Auto handoff shows its real setting.
  - Later-phase checks are SKIP.
  - There is no task-completion %.
- Verified:
  - `claude plugin validate` passes on 2.1.345.
  - `claude plugin test`: 6/6 (panel on 4 surfaces, widget, unknown context, disconnected, efficiency warning plus band hide, check card).
  - `tsc` against Claude Code's API types.
  - Vitest unit tests for the pure logic, including data-folder parity with the daemon.
  - A daemon route test.
- 2.1.220 rejects mods, so the main plugin stays mod-free.
- Installed by the user via the local marketplace on 2026-12-13. The main plugin worked in the desktop app at once: hooks recorded events and the MCP tools and agents appeared.
- `tokenmind-ui` 0.1.0 drew nothing in the desktop app. Cause: the desktop app starts sessions through the SDK (`isInteractive: false`, no surface) and attaches later.
- Fixed in 0.1.1: the mod goes live on `session.attach`, or at start if a surface is already attached, and opens the desktop widget once per session. Two new mod tests: 8/8.
- Desktop re-check: the 0.1.1 band shows in a new desktop session (`TokenMind · TokenMind · #1 · ctx 22% / 80% · ev 31`). The widget and the `/tokenmind-check` card also show (confirmed by the user).

**Follow-up, one plugin for Claude Code 2.1.345+ (ADR 0008):**
- Merge:
  - `tokenmind-ui` is merged into `plugins/claude-code` (0.2.0).
  - `hooks.json` holds the classic hooks and the UI module.
  - `plugin.json` states `engines.claude-code >=2.1.345`.
  - The marketplace lists one plugin.
- Commands:
  - The markdown commands and `bin/` are gone.
  - `/tokenmind-status`, `-context`, `-sessions`, `-logs`, `-memory`, `-dashboard` run the TokenMind CLI from the UI module (`$.process.run`), shown to the person only, so they cost 0 model tokens.
- The service starts itself:
  - The daemon writes `install.json` at each start.
  - Any hook that finds the daemon down starts it detached, with a 30 s cooldown and `TOKENMIND_AUTOSTART=0` to turn it off.
  - SessionStart waits up to 1.8 s and resends the same event.
  - Measured: about 340 ms, and the first event was recorded.
- `pnpm plugin:pack` builds `dist/tokenmind-plugin-0.2.0.zip`: 15 files, 25 KB, no personal paths or tokens. The unzipped copy passes `claude plugin validate` with no warnings.
- Doctor warns when the `claude` on PATH is older than 2.1.345.
- New tests:
  - Auto-start: unit and end to end.
  - UI CLI commands: argv, project folder, usage, CLI not found.
  - Doctor: old-version warning.
  - Plugin manifest: engines, modules, no `bin/`.
- Not done: uploading the zip in the desktop app, and reinstalling 0.2.0 in the app (the user is doing this).

**Follow-up, logo and credit (plugin 0.2.1):**
- Logo: `plugins/claude-code/assets/logo.svg`. It is a solid indigo (#4F46E5) rounded square with a white hexagon (the token) and three linked nodes (the memory), one of them yellow.
- `pnpm docs:logo` renders three PNGs with Playwright and Chrome:
  - the plugin icon, `.claude-plugin/icon.png` (1024 px)
  - the UI logo, `assets/logo-128.png`
  - the README logo, `docs/images/logo.png`
- Where it shows:
  - The panel, the widget and the `/tokenmind-check` card show the logo on the desktop app and a `◆` mark elsewhere, with "Developed by Avneesh".
  - `plugin.json` author is Avneesh.
- A unit test keeps the UI's version and credit in step with `plugin.json`.
- A plugin cannot add items to the desktop app's left sidebar.

**Follow-up, banner, badges and panel look (plugin 0.2.2):**
- `pnpm docs:brand` (was `docs:logo`) renders three things, reading every value from `plugin.json` and `package.json`:
  - the logo PNGs;
  - a README banner, `docs/images/banner.png`. It uses a solid night-indigo (#1E1B4B) background, the name in white and yellow, and a figure of hexagons, the logo's shape, for the parts TokenMind links;
  - six badges in `docs/images/badges/`: plugin version, Claude Code 2.1.345+, Node.js 24+, local-first, 0 model tokens for monitoring, developed by Avneesh.
- No star, download, rank or "trending" badge is drawn. The project has no public repository yet, and those numbers must come from a live source.
- Panel:
  - The header has the logo, the name in the logo's indigo, the version and a coloured status.
  - The project name is shown with the session.
  - Four tiles (context, events, memory, auto handoff) show recorded values.
  - Startup, efficiency and checks sit in rounded cards, and a card turns yellow when it has a warning.
  - The footer reads "TokenMind 0.2.2 · Developed by Avneesh · local-first · 0 model tokens".

**Follow-up, fairer repeated-read warning and more ways to open the panel (plugin 0.2.3):**
- Repeated reads count only reads with the same answer, so the same file unchanged and the same part of it. A read after the file changed starts a new count.
  - The daemon stores a hash of each tool answer (`tool_response_sha256`) in both consent modes, never the content without consent.
  - Events stored earlier have no hash and count as before.
  - Found in this session: re-rendering `banner.png` three times showed "read 3 times".
- The panel opens from three more places:
  - the **panel** button on the band;
  - **Open TokenMind panel** in the desktop right-click menu;
  - the pane's own "Plugin · tokenmind" tab.
- A plugin cannot add a button beside Share in the app's top bar.
- New tests: payload hashing in both modes, unchanged vs changed reads in the UI route, and the band and menu opening the panel.

**Follow-up, panel in the app's own style and context that matches the app (plugin 0.2.4):**
- Context was measured against the model's whole window. The panel said 20%, while the app's Context panel said 51% of the 400K auto-compact window.
  - The plugin now reads Claude Code's own local breakdown, `$.session.usage({ breakdown: 'summary' })`. It sends no request and costs no tokens.
  - The band, the panel, the efficiency rule and the prepare/handoff thresholds use that percentage.
  - Without a breakdown, the plain figures stand and the panel does not claim the auto-compact window.
- Panel redesign, after Claude Code's Context panel:
  - plain label/value rows, sections set apart by space, no boxes;
  - "51% used · 202.9K / 400K" and a bar split by category in the app's own colours;
  - a list of the largest parts with tokens and share;
  - Session rows, Startup, and Checks with its button.
- New tests:
  - breakdown vs plain measurement;
  - token formatting (202.9K, 400K, 1M);
  - free space and deferred tools never counted as used.

**Follow-up, public release preparation (ADR 0009):**
- The repository is on GitHub (`avneesh30/TokenMind`, private for now) under the MIT license (`LICENSE`).
- `PRIVACY.md` says that everything stays local and lists what is stored. The contact is the author's name and email.
- The service is packaged for npm. `pnpm npm:build` writes `dist/npm/tokenmind`: two bundled readable modules, the dashboard and the status-line scripts, with no dependencies. `serviceLayout()` tells the checkout from the package.
- The plugin finds the npm package's `tokenmind` command on PATH, for both auto-start and its commands. Without the service, it says how to install it.
- Verified from a packed tarball installed into a temporary prefix, with a temporary data folder on port 47999:
  - `tokenmind daemon start`, `status`, `doctor` (14 pass, 0 fail), `memory search` and `statusline status` work, and the dashboard answers 200;
  - the plugin hook recorded a SessionStart;
  - with no `install.json`, the hook started the packaged service by itself in 212 ms;
  - without the package on PATH, the hook prints the install hint.
- Not done, as these are the author's actions: `npm publish`, making the repository public, and the directory submission.

**Follow-up, plugin 0.2.6:**
- The panel no longer suggests a handoff that does not exist yet. It says "Alert at 80% … · no automatic handoff yet", and the Auto handoff row says "Not built yet".
- Past 80%, the warning names the alert threshold and says that TokenMind does not switch sessions yet.
- Finding: `$.session.load` can swap the conversation the way `/clear` does, but only in the terminal; the desktop app refuses it. No mod API creates a session in the desktop app's sidebar. Phase 5 has to plan around this.
- The npm package `tokenmind@0.1.0` is published by the author.

## Phase 5: Memory, checkpoints and the `/clear` handoff (built and verified locally, 2026-12-13)

Service 0.2.0, plugin 0.3.0, schema 3. ADR 0004 has the full design and results.

**Startup memory:**
- `@tokenmind/memory` picks records for a fresh start or a resume. A record scores higher when it matches the query, is newer (30-day half-life), has more confidence or is pinned.
- The packet stays within the startup budget (1,500 tokens) and the session cap (4,000). It is framed as data, not instructions.
- Every packet is recorded in `injections`, and the panel shows what was injected.
- It can be turned off with `memory.startupInjection`.

**Checkpoints:**
- Built from recorded events and git, with no model call:
  - the objective;
  - the task list from TodoWrite / TaskCreate / TaskUpdate;
  - files changed inside the project;
  - the last test and build runs;
  - unresolved errors;
  - recorded decisions;
  - branch, HEAD and a working-tree summary.
- Each checkpoint has a sha256 checksum over canonical JSON, and is validated before storing and before use.
- Saving supersedes older pending checkpoints. A claim is a one-time lease.

**Policy:**
- The panel sends Claude Code's own context figure to the service (`POST /api/v1/telemetry/context`, source `claude_code`).
- At a safe boundary: a checkpoint at 70%. At 80%, once the rotation gates allow it, a fresh checkpoint and one user-only line asking for `/clear`.
- The policy stands down when context falls. A handoff the person cancelled stays quiet until context falls.

**`/clear` handoff:**
- SessionEnd `clear` → STARTING_SUCCESSOR.
- SessionStart `clear` → a successor in the same logical conversation, which claims the checkpoint once and gets the continuation packet (≤ 3,000 tokens). The predecessor is archived.
- A damaged checkpoint injects nothing, tells the person, and needs recovery.
- After compaction, the session gets a bounded summary of itself.

**Controls:**
- Panel: the handoff row, and a **Prepare /clear handoff** / **Cancel handoff** button.
- Plugin commands: `/tokenmind-handoff [cancel]`, `/tokenmind-checkpoint`, `/tokenmind-continuation`.
- CLI: `tokenmind checkpoint`, `tokenmind handoff [cancel]`, `tokenmind continuation [id]`.
- Dashboard:
  - Overview: Checkpoint now, Request / Cancel handoff, injected tokens;
  - Tasks: Inspect, with the verified checkpoint and a copyable packet;
  - Sessions: copy the continuation prompt;
  - Settings: startup memory.

**Found on real data** (fixed and covered by tests):
- the first path character was lost in the git summary;
- grep and heredoc commands were counted as tests;
- edits outside the project were listed;
- exploratory command failures were counted as unresolved errors.

**Live check:**
- In headless Claude Code 2.1.345 (`claude -p`, stream-json, an isolated data folder, the installed plugin turned off for that run only), `/clear` fired SessionEnd `clear` and then SessionStart `clear` with a new session id.
- The hook returned the continuation packet, and the stored chain matched the design.
- The model turns failed because that binary's sign-in had expired. Still open:
  - that the model reads the packet;
  - Stop `systemMessage` staying out of model context;
  - TaskCreate numbering;
  - the desktop app's `/clear`.

**Not in this phase:**
- standalone task records;
- memory curation from checkpoints;
- pause management;
- automatic handoff without `/clear` (managed mode, ADR 0003).

**Follow-up, task restore after compaction is the main path (service 0.2.1, plugin 0.3.1):**
- A plugin cannot compact, clear or start a session itself. The only path that needs no click is the compaction Claude Code does on its own, so that path is now the main feature.
- Restores no longer stop in long sessions. After every compaction the session gets its task back: objective, pending steps, files, test results, errors, decisions, and up to 8 pinned memory records.
  - Before, the 4,000-token cap counted every injection in the physical session, so restores stopped after one or two compactions.
  - Now the cap counts per context window, because compaction and `/clear` drop the earlier text.
- The 80% line now says there is nothing to do, and that `/clear` gives a fully fresh context if wanted.
- The panel and checklist show "restores after compaction" and how many restores there were. The Overview shows the count too.
- New setting `memory.compactionRestore` (default on), with a checkbox on the Settings screen.
- Checked live afterwards: an auto-compaction in the desktop app delivered the `compaction` packet to the model (capabilities, compaction table).
- Gap seen live: the packet's objective came from the session's first prompt, which can be stale in a long session.

**Secret Shield follow-up (service 0.3.1, plugin 0.4.1):**
- A pasted SMTP password (`Password - <value>`) got through.
- **Added:**
  - prose labels;
  - `*_SECRET_KEY` names;
  - for pasted text only: random-looking tokens with no label, and credential blocks;
  - project memory: stored values are hidden in every later session;
  - `tokenmind secret add [kind]`, typed on the terminal and never shown.
- **The guard now refuses only placeholders the session knows,** so tests and docs can show examples.
- **False finds from reading this repository live, now fixed:**
  - the word "secret" from `{ secret: 'secret' }`;
  - "pass" across a line break;
  - "Pass --flag".
- **Tests:**
  - 17 detector tests;
  - 25 plugin tests;
  - 5 vault tests;
  - 3 CLI `secret add` tests.

**Secret Shield built (ADR 0011, service 0.3.0, plugin 0.4.0):**
- Asked for: every common key, and personal, financial and health data (Aadhaar, PAN, cards and the rest), hidden from the model.
- **Plugin:**
  - The detector covers about 45 provider key shapes, name-based `.env`, YAML and JSON values, URL passwords and auth headers.
  - Personal, financial and health rules use checksums where they exist (Verhoeff, Luhn, mod-97, NHS, ABA, NPI), or a label before the value.
  - The person can add their own patterns.
  - Masking covers prompts, attachments and every tool result.
  - A write or command that holds a placeholder is refused, never rewritten. A refusal is the only way that works in auto mode.
- **Service:**
  - An encrypted vault (AES-256-GCM, its key in the Keychain, else an owner-only file), numbered per project by an HMAC fingerprint, with routes to register, reveal, mask, list and forget.
  - `tokenmind secret get | reveal | list | forget`: `get` only into a pipe or `$(…)`, `reveal` only on a terminal.
- **Settings:** a Secret Shield panel: on or off, the four kinds, what happens when a check fails, and the person's own patterns.
- **Spike lessons, now in the rules:** a wrong find no longer spreads to every match, and code is left alone.
- **Tests:**
  - 13 detector and masking tests;
  - 4 plugin tests;
  - 4 vault tests;
  - 1 CLI integration test.
- **Still to check live:**
  - a masked success tool result;
  - `@file` attachments;
  - settings hooks and the masked prompt;
  - the Keychain on first use.

**Design, Secret Shield (ADR 0011):**
- Asked for: a pasted key or personal data shows as a masked chip, and the model cannot read it.
- The plan:
  - mask the value in the prompt and in tool output, as `⟦secret:<kind>#<n>⟧`;
  - keep the real value in an encrypted daemon vault, with its key in the Keychain;
  - put it back only inside a tool call.
- Detection makes no model call: `$.session.redact`, TokenMind's own key patterns, and checked PII patterns (Aadhaar with Verhoeff, cards with Luhn, PAN, IFSC, email, phone).
- When masking fails, the prompt is blocked by default: here, failing open would leak the value.
- A throwaway dev mod, `tm-shield-spike`, is ready for a live run with a fake `TMSECRET-…` value. It tests masking in the prompt, putting the value back into Bash, masking the output, and the transcript.

**Design, Mission mode (ADR 0010, proposed; nothing built):**
- Asked for: TokenMind should run a long task itself, not only watch and restore it.
- The 2.1.345 mod API documents `$.prompt.submit` (a plugin starts a turn), `$.agent.spawn` and `$.session.send`. Spike run on 2026-12-14, headless `claude -p` with a throwaway mod on haiku:
  - a `turn.complete` hook's submit started a second turn with origin `plugin`;
  - `agent.spawn` started and finished a subagent loop;
  - `waitUntil` kept the run alive.
  - The model's answers were not seen: that run's login had expired. Recorded in capabilities §5a as engine-verified, with the model answer still open.
- ADR 0010 covers the mission record (goal, done-when, budget, state, evidence), a deterministic loop on `turn.complete`, and the safety rules. It also orders the later layers: fix memory, swarm, project brain.
- Before building: a live run with a working login, a desktop-app check, and the interplay with auto compact and queued prompts.

**Follow-up, the plugin source is named `tokenmind`:**
- The marketplace was `tokenmind-local`, so the plugin showed as `tokenmind@tokenmind-local`. It is now `tokenmind`, and the plugin is `tokenmind@tokenmind`.
- An existing install moves once: uninstall, remove the old source, add it again, install. The README has the four commands. TokenMind's data lives in the service's folder and is kept.

**Follow-up, the prompt cache after a break (service 0.3.5, plugin 0.4.5):**
- Asked for: a handoff before a break, so a return does not pay to re-write the whole conversation to the cache.
- Measured first, over the 40 newest transcripts on this machine (15,077 requests): 40 requests after a gap of more than an hour re-wrote 85k–320k tokens each, 9.6M tokens in all (1-hour cache). This project's long session had 5 of them (654k).
- Plugin:
  - a `turn.step` hook on the main loop keeps when each request went out, the cache lifetime its usage names (5 minutes or 1 hour; a read keeps the last write's), and the tokens the next request re-sends;
  - a 1-minute timer marks the cache cold once the lifetime has passed with 50k tokens or more. The band then says what the next message re-writes and suggests `/tokenmind-handoff`, then `/clear`;
  - the next request clears the hint.
  - It is a hint only: TokenMind starts nothing, because a fresh session has the continuation summary and not the conversation.
- Ledger: `coldStarts` counts main requests sent after the last write's lifetime that wrote at least half of a 50k+ context again, with the idle time of each. It is shown in `tokenmind ledger` and the session drawer.
- Not run live yet: the band hint in a real session after an hour idle.

**Follow-up, shortening long command output (service 0.3.4, plugin 0.4.4):**
- Asked for: keep long tool output from riding along with every later request.
- Measured first, over the 40 newest transcripts on this machine:
  - Bash outputs above 8,000 characters were 331 of 12,753 calls and held ~1M tokens;
  - Claude Code already shortens and saves output above ~30,000 characters (`persistedOutputPath`, `stdoutHoldsOutputEnd`), so this lowers that point and does not add a second scheme.
- New setting `toolOutput`, off by default: threshold 8,000 characters, keep 2,500 from the start and 2,500 from the end. There is a panel in Settings.
- Plugin `hooks/trim.ts`. On a successful Bash call whose output passes the threshold:
  - it keeps whole first and last lines and leaves a note: "[TokenMind left out N characters (L lines) … All of it is in <file> …]";
  - it writes the whole output to that file, in the session's scratchpad (`tokenmind-output/`), else beside the transcript (`tool-results/`).
  - It runs after Secret Shield, so the file holds masked text.
  - It never touches errors, interrupted or background commands, images, or output Claude Code saved itself.
  - It fails open: if the file cannot be written, the model reads the whole output.
- The token ledger counts shortened outputs and the characters left out, from the note in the transcript, because core records a hook's own `result`. CLI and dashboard show it.
- Not run live yet: a shortened output in a real desktop session, and the model reading the saved file.

**Follow-up, the fixed load per request (service 0.3.3, plugin 0.4.3):**
- Asked for: the safest saving first. Cut what every request carries and the work never uses.
- `analyzeFloor` (in `@tokenmind/metrics`) reads the load from transcript records that are not documented: `api-request-shape`, `deferred_tools_delta`, `mcp_instructions_delta`, `skill_listing`, `agent_listing_delta` and `instructions`. They are listed in `docs/capabilities.md` §9.
  - It splits the load by source: Claude Code, the Claude app's own servers, and each connector, MCP server or plugin.
  - It starts the listings over at each compaction.
  - It counts uses of each source: tool calls, Skill and Agent runs, and slash commands.
  - Only names and sizes leave it.
- `floorReport` takes the load from a project's newest session and the uses from all of them.
  - "Yours, not used" covers only what the person added; Claude Code and the app are shown apart.
  - The first request's measured context is shown next to the estimate.
- `GET /api/v1/projects/:id/floor` reads the last 20 sessions' transcripts inside Claude Code's `projects` folder. Both analyses share one cached read.
- `tokenmind floor`, `/tokenmind-floor`, and a panel on Analytics.
- TokenMind changes no setting: it names what to switch off and where.
- Measured on this project's long session:
  - every request carried ~59k (estimated) against 75k measured for the first;
  - ~20k of that came from sources added and never used: claude-artifacts ~5.8k, Toolwright ~4.9k, computer-use ~1.3k, Blender ~1.3k, and others;
  - over 1,426 requests that is ~28M tokens, mostly cache reads.
- The transcript is an undocumented source, now labeled so in the ledger and floor reports, as ADR 0002 requires.

**Follow-up, the token ledger (service 0.3.2, plugin 0.4.2):**
- Asked for: what the plugin really saves, and what it costs in accuracy, measured, not claimed.
- New package `@tokenmind/metrics`: `analyzeTranscript` reads one transcript (JSONL) with no model call.
  - Usage is counted once per `message.id`; subagent (sidechain) requests are kept apart.
  - Context per request: first (the fixed floor), median, p90, max.
  - Each compaction: the context before and after it, and signals over the last 30 tool calls and 5 prompts before it and the first after it: failed tools, re-reads of files Claude did not change, re-reads after it of files read before it, and prompts that read as a correction (estimated from words, English and Hinglish).
- Daemon `GET /api/v1/sessions/:id/ledger`: takes the transcript path from the session's hook events and reads it only when it lies inside Claude Code's `projects` folder (`CLAUDE_CONFIG_DIR` honoured). Otherwise the answer is `unknown` with the reason. Results are cached by size and mtime.
- `tokenmind ledger`, `/tokenmind-ledger`, and a Token ledger section in the dashboard's session drawer.
- Measured on this project's own long session (1,397 requests, 9 compactions): cache read 322M is 98.8% of the input side; the floor is 75k; context after a compaction is 92k–145k; failed tools 1.5%; 0 earlier files read again in the 30 tool calls after each compaction.
- Not measured: the accuracy of the work itself. These are signals to compare changes by.

**Follow-up, optional auto compact at the handoff threshold (service 0.2.3, plugin 0.3.4):**
- Asked for: a fresh context without a click, as a new session would give.
- A plugin cannot start a session in the desktop app, but it can compact between turns (`$.session.compact`).
- New setting `autoCompact`, off by default, with a checkbox in Settings and a row on the Overview.
  - When a main-conversation turn ends at or above the handoff threshold, the plugin compacts. The SessionStart `compact` restore gives the task back.
  - It runs once per rise past the threshold and arms again below the prepare threshold.
  - The cooldown is 5 minutes after a run or a skip. After a busy moment it tries again when the next turn ends.
- The band now shows the checkpoint and compaction line before other warnings at the threshold.
- Not run live yet: a real `$.session.compact` from the plugin in the desktop app.

**Follow-up, an empty memory says how to fill it (plugin 0.3.3):**
- With no records stored, the checklist said "Memory restore: none injected", which read like a fault.
- Memory holds only what the person records (no model writes it). The line now says "nothing stored yet · ask Claude to record a decision, or add one in the dashboard".

**Follow-up, the objective follows the current work (service 0.2.2):**
- Live, a long session's packet named the session's title ("Tokenmind project name"), set when it started, as the objective.
- The desktop app's task list tool (`…__update_plan`) had its plan text hidden by the sanitizer, so the checkpoint could not read it.
  - Its intro line and step titles are now kept, like the other task tools' titles, and for that tool only.
  - The checkpoint follows its `items`, `advance`, `done` and `start`.
- The objective is now the first of:
  - the plan's intro;
  - the step in progress;
  - the latest prompt that asks for work (4 words or more; not a shell or slash command; prompts are kept only with consent);
  - the session title, marked as possibly out of date.
- Events stored before this change keep their plan text hidden, so older sessions fall back to the marked title.

**Follow-up, the band can come back (plugin 0.3.2):**
- **hide** used to remove the band for the rest of the session with no way back.
- Now `/tokenmind` shows it again, and the panel has a **Show band** button while it is hidden.
