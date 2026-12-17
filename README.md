<p align="center"><img src="docs/images/banner.png" alt="TokenMind: context, memory and sessions for Claude Code. Developed by Avneesh." width="100%"></p>

<p align="center">
  <img src="docs/images/badges/version.svg" alt="plugin version">
  <img src="docs/images/badges/claude-code.svg" alt="Claude Code 2.1.345 or newer">
  <img src="docs/images/badges/node.svg" alt="Node.js 24 or newer">
  <img src="docs/images/badges/local-first.svg" alt="local-first">
  <img src="docs/images/badges/monitoring.svg" alt="monitoring costs 0 model tokens">
  <img src="docs/images/badges/author.svg" alt="developed by Avneesh">
</p>

# TokenMind

Developed by Avneesh.

TokenMind is a local-first context, memory and session manager for Claude Code. It watches your Claude Code sessions through plugin hooks and keeps project memory in a local SQLite database. It shows how full the context window is and what each session did. It works on your machine only, and its monitoring, status and diagnostics make no model calls.

![Overview screen](docs/images/overview.png)

**Status:** Phase 5 of 8. The daemon, storage, CLI, dashboard, Claude Code plugin (hooks, MCP server, commands, agents), status line, `doctor`, startup memory, checkpoints and the `/clear` handoff are built and tested on this machine. The plugin runs in the Claude desktop app (Claude Code 2.1.345+). [Known limitations](#known-limitations) lists what is still untested. Details: [docs/progress.md](docs/progress.md).

---

## Contents

1. [How it works](#how-it-works)
2. [Requirements](#requirements)
3. [Quick install (npm)](#quick-install-npm) · [Install from source](#install-from-source-step-by-step)
4. [Connect Claude Code](#connect-claude-code)
5. [Check that everything works](#check-that-everything-works)
6. [Using the dashboard](#using-the-dashboard)
7. [Command reference](#command-reference)
8. [Continuing after compaction or /clear](#continuing-after-compaction-or-clear)
9. [Secret Shield: keys and personal data the model never reads](#secret-shield-keys-and-personal-data-the-model-never-reads)
10. [What costs model tokens](#what-costs-model-tokens)
11. [Troubleshooting](#troubleshooting)
12. [Stop, uninstall and remove data](#stop-uninstall-and-remove-data)
13. [Where data lives and privacy](#where-data-lives-and-privacy)
14. [Development](#development)

---

## How it works

```text
 Claude Code session
   │  hooks (SessionStart, prompts, tool calls, compaction, stop, end …)
   │  status line (context window numbers, after each reply)
   ▼
 TokenMind daemon  ── 127.0.0.1 only, local token required
   │  SQLite: projects, sessions, events, memory, context samples
   ▼
 Dashboard (browser) · tokenmind CLI · status line · MCP tools inside Claude
```

- **Daemon:** a small background service on your computer. Everything else talks to it.
- **Plugin:** this is the part that runs inside Claude Code. Its hooks send each event to the daemon and then exit. They never block Claude Code; if the daemon is off, Claude Code carries on normally.
- **Status line** (optional): one line at the bottom of Claude Code, for example `TokenMind | my-app | #1 | ctx 42%/80% | ev 14 · 3s | native`. It is the source of the context percentage.
- **Dashboard:** a web page served by the daemon at `http://127.0.0.1:<port>`.
- **Task restore:** when context fills up, TokenMind saves a checkpoint of the task (at 70%, again at 80%). When Claude Code compacts the conversation, as it does by itself near the limit, TokenMind gives the session its task back: objective, pending steps, changed files, recent test results and pinned memory. Nothing to click. For a fully fresh context, run `/clear` and the new session continues the task. See [Continuing after compaction or /clear](#continuing-after-compaction-or-clear).

## Requirements

| Need | Version | Check with |
|---|---|---|
| macOS | arm64 tested; Linux and Windows paths exist but are untested | |
| Node.js | 24 or newer | `node --version` |
| pnpm | 10 or newer (tested with 12.29); only to install from source | `pnpm --version` |
| Claude Code | **2.1.345 or newer** (tested: 2.1.345). The Claude desktop app ships it; a `claude` on PATH that is older gets no TokenMind UI or commands | `claude --version` |
| Google Chrome | Only for the screenshot script and the end-to-end tests | |

---

## Quick install (npm)

The fastest way to use TokenMind. You need Node.js 24 or newer and Claude Code 2.1.345 or newer.

1. Install the TokenMind service:
   ```bash
   npm install -g tokenmind
   ```
2. Add the plugin to Claude Code:
   ```bash
   claude plugin marketplace add avneesh30/TokenMind
   ```
   ```bash
   claude plugin install tokenmind@tokenmind
   ```
3. Restart Claude Code and start a new session.

You never have to start the service by hand. When a session begins and the service is not running, the plugin finds the `tokenmind` command on your PATH and starts it in the background. Open the dashboard with `tokenmind dashboard`. Privacy: [PRIVACY.md](PRIVACY.md).

The rest of this guide installs TokenMind from this repository, for development.

## Install from source, step by step

All commands run from the TokenMind folder unless a step says otherwise.

### Step 1: Install dependencies

```bash
cd /path/to/TokenMind
pnpm install
```

### Step 2: Build the dashboard

```bash
pnpm build
```

This type-checks everything and builds the dashboard into `apps/dashboard/dist`. The daemon serves it from there. Run it again after you pull changes.

### Step 3: Start the background service

```bash
pnpm tokenmind daemon start
```

You should see `TokenMind daemon started: http://127.0.0.1:<port> (pid …)`. The first start creates the data folder, the database and a private access token.

You need to do this once. Each start records where this folder is (`install.json` in the data folder). After that, the plugin starts the service by itself whenever a Claude Code session starts and it is not running, for example after a reboot. To turn that off, set `TOKENMIND_AUTOSTART=0`.

### Step 4: Run the health check

```bash
pnpm tokenmind doctor
```

Each line is `pass`, `warn`, `fail` or `skip`, with a fix for anything that is not a pass. Right after installing, expect warnings for "Claude Code plugin" (not installed yet), "Hook events received" (no session yet) and "Status line" (optional). The next section fixes them.

### Step 5: Open the dashboard

```bash
pnpm tokenmind dashboard
```

This opens your browser already signed in. The link holds a one-time code that works once, within 60 seconds. Run the command again whenever you need a new link. `--print` shows the link instead of opening it.

### Optional: look around with sample data first

```bash
pnpm tokenmind demo dashboard   # separate demo service with sample data, opens it
pnpm tokenmind demo stop        # stop it
```

Demo mode uses its own data folder. Every screen shows a yellow "Demo mode" bar, and nothing from your real sessions is shown or changed.

---

## Connect Claude Code

The plugin lives in `plugins/claude-code` and needs Claude Code 2.1.345 or newer. Choose one of the three ways below. None of them changes your Claude Code settings until you run it yourself.

### Option A: install it permanently (recommended)

```bash
claude plugin marketplace add /path/to/TokenMind
claude plugin install tokenmind@tokenmind
```

The first command registers this folder as a plugin source named `tokenmind`. The second installs the plugin for your user, in all projects. Then quit the Claude desktop app with `Cmd + Q`, open it again and start a **new** session.
- Check it with `claude plugin list`.
- Plugins installed this way do not appear on the desktop app's Plugins page, but they load in its sessions.
- This path was run on this machine with the desktop app (Claude Code 2.1.345).

To update after you change the plugin: raise `version` in `plugins/claude-code/.claude-plugin/plugin.json`, run `claude plugin update tokenmind@tokenmind`, and restart the app.

Installed under the old source name `tokenmind-local`? Move to the new name once:

```bash
claude plugin uninstall tokenmind@tokenmind-local
```
```bash
claude plugin marketplace remove tokenmind-local
```
```bash
claude plugin marketplace add /path/to/TokenMind
```
```bash
claude plugin install tokenmind@tokenmind
```

Your TokenMind data (memory, sessions, settings) is kept: it lives in the service's folder, not in the plugin.

### Option B: upload it in the desktop app

```bash
pnpm plugin:pack
```

This builds `dist/tokenmind-plugin-<version>.zip`, which holds only the plugin's own files, with no data or tokens. Then in the desktop app go to **Plugins → Add → Upload plugin** and pick that zip.
- Uploading puts a copy in your Claude workspace, so the copy leaves this computer.
- Every change needs a new zip and a new upload.
- The zip passes `claude plugin validate`, but uploading it has not been tried yet.

### Option C: try it for one session (nothing is installed)

Open a terminal in **your own project**, not the TokenMind folder, and run a Claude Code 2.1.345 or newer:

```bash
cd /path/to/your-project
claude --plugin-dir /path/to/TokenMind/plugins/claude-code
```

The plugin is active only in this session. When you close it, nothing stays behind.

### What you see in Claude Code

Everything below costs zero model tokens, and every value is real.

1. **A startup line, for you only:**
   ```text
   TokenMind active · your-project · session #1 (startup) · 0 memory records stored, none injected · native mode
   ```
   If the service was not running, the plugin starts it and adds ` · service started automatically`.
2. **A band above the prompt:** `● TokenMind · your-project · #1 · ctx 22% / 80% · ev 31`.

   | Part | Meaning |
   |---|---|
   | ● | Green below the prepare threshold (70%), yellow from 70%, red from the handoff threshold (80%) |
   | `your-project` | The TokenMind project for this folder |
   | `#1` | Session number within the conversation |
   | `ctx 22% / 80%` | Context used and the handoff threshold. It is measured as Claude Code's own Context panel measures it, against the auto-compact window, so the two agree. `unknown` until the first reply |
   | `ev 31` | Events recorded in this session. **If a new prompt doesn't raise it, the hooks aren't firing** |

   **After a break**, the band says when the prompt cache has expired with a large context:
   ```text
   ⏸ Cache expired (idle 1h 15m): your next message re-writes ~312k tokens · to start small, run /tokenmind-handoff, then /clear
   ```
   - The cache keeps the conversation for 5 minutes or 1 hour after each request; Claude Code reports which.
   - Once that lapses, the next message writes the whole conversation to the cache again, which costs more than reading it.
   - A handoff restarts from TokenMind's continuation instead. That starts small, but the new session has only the summary, not the full conversation.
   - The hint shows only from 50k tokens. It goes away with the next request. `tokenmind ledger` counts these cold starts.

   **hide** removes the band for the current session. `/tokenmind`, or **Show band** in the panel, brings it back. A new session shows it again.

3. **A small widget (panel)** with the TokenMind logo and "Developed by Avneesh", drawn in the style of Claude Code's own Context panel. It shows:
   - "51% used · 202.9K / 400K", with a bar split by what fills the context;
   - the largest parts, such as Messages, MCP tools and the system prompt, with tokens and share;
   - session rows: events, tool calls, prompts, cost (estimate), memory and auto handoff;
   - the startup checklist and checks.

   It opens by itself in the desktop app, and `/tokenmind` opens it anywhere. You can drag it, for example into the column beside the chat, where it shows as a **Plugin · tokenmind** tab. Two more ways open it: the **panel** button on the band above the prompt, and **Open TokenMind panel** in the desktop app's right-click menu. The app's left sidebar and its top bar (Share and the rest) belong to the app; plugins cannot add buttons there. It shows the session, a context bar, health, memory count and auto handoff ON or OFF. When it is open beside the chat, it also shows the startup checklist, efficiency figures and a **Run checks** button.
4. **An efficiency warning.** It appears when the same file was read 3 or more times unchanged (a read after the file changed, or of another part of it, starts a new count), when 3 or more tool calls failed, or when context passes the prepare threshold. It comes with a recommendation built only from those findings.
5. **`/tokenmind-check`**, which runs every health check and shows a card of PASS, WARN, FAIL and SKIP. Checks for later phases are SKIP, never counted as passed.

If the service cannot be reached, the band says `TokenMind · disconnected`, and Claude Code continues normally.

The project is added to TokenMind automatically on its first session. To add one by hand: `pnpm tokenmind attach /path/to/your-project`.

### Optional: the status line (context percentage)

Without it, TokenMind shows the context window as `unknown`. Installing it changes one key in `~/.claude/settings.json`, so it is a two-step command:

```bash
pnpm tokenmind statusline install         # shows the exact change, writes nothing
pnpm tokenmind statusline install --yes   # applies it
```

- A backup of `settings.json` goes to `<data folder>/backups/` first, and only the `statusLine` key changes.
- If you already have a status line, it keeps running and its output appears above the TokenMind line.
- To undo: `pnpm tokenmind statusline uninstall --yes`, which puts your previous status line back.
- To check: `pnpm tokenmind statusline status`.

The line looks like this, with each field described below:

```text
TokenMind | your-project | #1 | ctx 42%/80% | ev 14 · 3s | native
```

| Field | Meaning |
|---|---|
| `your-project` | The TokenMind project for this folder |
| `#1` | Session number within the conversation |
| `ctx 42%/80%` | Context window used, and the handoff threshold from Settings |
| `ev 14 · 3s` | Hook events recorded for this session, and the age of the last one. **If a new prompt doesn't raise this number, the hooks aren't firing** |
| `native` | Mode: TokenMind observes and suggests; it does not control Claude Code |

`TokenMind | disconnected | …` means the daemon is not running, and `no session yet` means no SessionStart has been recorded for this session.

---

## Check that everything works

1. Start a Claude Code session in your project (Option A or B). You should see the "TokenMind active" line.
2. Send any prompt. If you installed the status line, the `ev` number goes up.
3. In a terminal, from your project folder:

   ```bash
   pnpm -C /path/to/TokenMind tokenmind logs       # recent events with hook timing
   pnpm -C /path/to/TokenMind tokenmind sessions   # sessions of this project
   pnpm -C /path/to/TokenMind tokenmind context    # context % of the active session
   pnpm -C /path/to/TokenMind tokenmind doctor     # every check
   ```

   `-C` runs TokenMind's script from anywhere; the commands still use the folder you are in.
4. Open the dashboard (`pnpm tokenmind dashboard`). On **Overview**, the current session, its context bar and the recent events update live.

When everything is connected, `doctor` shows pass for "Claude Code plugin", "Plugin hooks registered", "Hooks reachable", "Status line" and "Context telemetry". "Checkpoint engine" builds, verifies and claims a checkpoint on a temporary in-memory fixture.

---

## Using the dashboard

The left sidebar switches screens, and the **Project** menu at the top picks the project. Every screen updates live while the daemon runs (the `Live` badge, top right). Next to it, `ctx` shows the context of the latest session, and the monitor icon switches between light, dark and system themes.

TokenMind never shows numbers it does not have. When data is missing, a screen says `unknown`, `stale` or "no source connected" and explains why.

### Overview

![Overview](docs/images/overview.png)

Your starting point. It shows:
- **Current session:** conversation, session id, model, state, and the context bar with its prepare (70%) and handoff (80%) markers.
- **Handoff:** your thresholds and whether automatic handoff is on (off by default).
- **Usage:** measured numbers only.
- **Integration health:** the last doctor result.
- **Recent events.**

**Checkpoint now** saves a checkpoint of the current session. **Request handoff** saves one and gets the task ready for `/clear`; while a handoff is pending, the same button cancels it.

### Projects

![Projects](docs/images/projects.png)

All attached projects. You can attach a folder, rename, export as JSON, detach (stop recording, keep the data), re-attach, or delete. Deleting asks you to type the project's name.

### Sessions

![Sessions](docs/images/sessions.png)

Conversations, each with the physical Claude Code sessions that worked on it: start reason (startup, clear, resume …), end reason, model and state. Click a session to see its handoff chain, its token ledger and its events.

The **token ledger** is measured from the session's transcript, which Claude Code names in every hook event. TokenMind reads only files inside Claude Code's `projects` folder, and makes no model call. It shows:
- tokens counted once per API message: cache read, cache write, output and uncached input, with subagents apart;
- the context sent per request (first, median, p90, max). The first request is the fixed floor: system prompt, tools, MCP servers and memory;
- each compaction, with the context before and after it, and what the work looked like on each side: files read again that had not changed, failed tool calls, and prompts that read as a correction.

These are signals to compare changes by, not an accuracy score. Re-reads count the Read tool only. Corrections are estimated from words.

### Memory

![Memory](docs/images/memory.png)

Durable project facts, decisions and conventions, with these actions:
- Search, filter, add, edit, pin, invalidate, delete and export.
- **Reindex** rebuilds the search index.
- Searching shows which records would fit the startup budget (1,500 tokens, estimated) if they were sent to the model.
- Indexing of prompt text is off by default; only lengths and hashes are stored.

Decisions that Claude records through the MCP tool appear here with confidence 0.60, so you can review them.

### Tasks

![Tasks](docs/images/tasks.png)

Tasks and checkpoints. **Inspect** shows a checkpoint, whether its checksum verifies, and the exact continuation packet, with a **Copy** button. Checkpoints that failed validation are listed at the top. The screen also explains when a handoff is allowed: only at a safe point, with a saved and verified checkpoint.

### Activity

![Activity](docs/images/activity.png)

Live stream of every recorded event, with tabs for activity, errors and audit, plus filters. Click an event to see its stored details. These are metadata only: prompt text and file contents are never stored.

### Models

![Models](docs/images/models.png)

Known models, the routing strategy, the "never downgrade" list (security, payments, migrations …), and which model tier each plugin agent uses.

### Analytics

![Analytics](docs/images/analytics.png)

Event and session counts. Token, overhead and savings figures say "not available" until a measured source exists; they are never estimated.

**Fixed load per request** shows what every request of this project carries before the conversation:
- Claude Code's own prompt and tools;
- the Claude app's features;
- each connector, MCP server and plugin you added, with how often your recent sessions used it.

What you added and never used comes first. These sources cost tokens on every request and help nothing in this project. TokenMind changes nothing: switch them off yourself in `/mcp`, `/plugin` or the desktop app's Connectors settings. The figures come from session transcripts (an undocumented source) as chars/4 estimates, next to the first request's measured context. `tokenmind floor` and `/tokenmind-floor` print the same report.

### Integrations

![Integrations](docs/images/integrations.png)

Claude Code CLI, plugin, status line and MCP server state, hook health per event type, and the full `doctor` table. **Run diagnostics** runs the checks again and stores the result.

### Settings

![Settings](docs/images/settings.png)

Global and per-project settings:
- Prepare and handoff thresholds (70/80; the handoff threshold must be higher).
- Automatic handoff (off by default) and memory budgets.
- **Shorten long command output** (off by default). Command output stays in the conversation and is sent again with every later request. Above the threshold (8,000 characters), Claude reads the first and last lines and a note naming a file that holds all of it. It reads that file when the middle matters. Failed commands are never shortened. `tokenmind ledger` counts what was left out.
- Indexing options, routing, and the startup message.

Changes are validated before saving. You can export the settings or reset them to defaults.

Dark theme:

![Overview, dark theme](docs/images/overview-dark.png)

---

## Command reference

### Terminal (`pnpm tokenmind …`, zero model tokens)

From another folder, use `pnpm -C /path/to/TokenMind tokenmind …`. Add `--json` to any command for machine-readable output.

| Command | What it does |
|---|---|
| `status` | Daemon, projects, active sessions, last event |
| `doctor` | Every local health check, with a fix for each problem. Exit code 1 if anything fails |
| `daemon start\|stop\|status\|restart` | Control the background service |
| `dashboard [--print] [--dev]` | Open the dashboard signed in (`--print` shows the link) |
| `attach <path> [--name <label>]` | Attach a project folder |
| `projects` | List attached projects |
| `context` | Context % of this folder's active session |
| `floor` | What every request carries before the conversation, by connector, MCP server and plugin, and which ones your recent sessions used |
| `ledger` | This session's token ledger, read from its transcript: requests, cache read and write, output, context sent per request, each compaction, and accuracy signals (re-reads, failed tools, corrections) |
| `sessions` | Recent sessions of this folder's project |
| `logs` | Recent events with hook timing, and hook errors |
| `memory search <words>` | Search this project's memory |
| `secret get\|reveal\|list\|forget [ref]` | Values Secret Shield hid. `get` prints one into a pipe or `$(…)` for a command; `reveal` shows it on your terminal only; `list` never shows values |
| `secret add [kind]` | Teach Secret Shield a value it missed. You type it on your terminal and it is not shown; it is hidden from then on in this project |
| `checkpoint` | Save a checkpoint of this session now |
| `handoff [cancel]` | Get the task ready to continue after `/clear`, or call that off |
| `continuation [id]` | Print the continuation packet of the latest (or given) checkpoint |
| `statusline install\|uninstall\|status [--yes]` | Show, then with `--yes` apply, the status line change |
| `demo start\|stop\|dashboard` | Sample data in a separate demo folder |
| `db migrate` | Apply database migrations (the daemon also does this on start) |

### Inside Claude Code

| Slash command (0 model tokens, shown to you only) | Same as |
|---|---|
| `/tokenmind` | Opens the TokenMind panel |
| `/tokenmind-check` | `tokenmind doctor`, drawn as a card |
| `/tokenmind-status` | `tokenmind status` |
| `/tokenmind-context` | `tokenmind context` |
| `/tokenmind-ledger` | `tokenmind ledger` |
| `/tokenmind-floor` | `tokenmind floor` |
| `/tokenmind-sessions` | `tokenmind sessions` |
| `/tokenmind-logs` | `tokenmind logs` |
| `/tokenmind-memory <words>` | `tokenmind memory search <words>` |
| `/tokenmind-dashboard` | `tokenmind dashboard` |
| `/tokenmind-handoff [cancel]` | `tokenmind handoff [cancel]` |
| `/tokenmind-checkpoint` | `tokenmind checkpoint` |
| `/tokenmind-continuation` | `tokenmind continuation` |

| MCP tool (Claude calls it when useful) | What it does |
|---|---|
| `search_memory` | Search this project's memory |
| `get_project_context` | Sessions, pinned memory within budget, context % |
| `list_sessions` | Recent sessions |
| `record_decision` | Save a decision (secrets are redacted; you can review it in Memory) |

| Agent | Model | Use for |
|---|---|---|
| `tm-light` | Haiku | Docs, labels, formatting, simple searches. Never security, payments, migrations |
| `tm-standard` | Sonnet | A component, endpoint, query or test within one module |
| `tm-strong` | Opus | Architecture, security, hard debugging, review |
| `memory-curator` | Haiku | Find duplicate or outdated memory and propose fixes (asks before changing) |

---

## Continuing after compaction or /clear

1. At the end of each turn TokenMind reads the context figure Claude Code reports. At **70%** it saves a checkpoint. A checkpoint is built from what was recorded, with no model call:
   - the task list (TodoWrite, tasks, or the desktop app's task list);
   - the objective: the task list's summary line, else the step in progress, else your latest prompt that asks for work (prompts are kept only with transcript consent), else the session's title, marked as possibly out of date;
   - files changed in the project;
   - the last test and build runs;
   - unresolved errors;
   - decisions;
   - git branch and HEAD.
2. At **80%** it saves a fresh checkpoint and shows you one line (shown to you only) saying that there is nothing to do.
   - **Optional, auto compact:** with Settings → Auto compact at the handoff threshold (off by default), TokenMind compacts the conversation itself when the turn ends at 80%, the same as running `/compact`, instead of waiting for Claude Code's own compaction near the limit. It runs once per rise past 80% and arms again when context falls below 70%. Subagent turns never trigger it. Compaction is Claude Code's own and uses model tokens, as its automatic compaction does.
3. **Automatic:** near the limit Claude Code compacts the conversation by itself (or you run `/compact`). Compaction summarizes away details. Right after it, TokenMind gives the session its task back: a packet of at most 3,000 tokens (an estimate) built from the session's events, with pinned project memory. This happens after every compaction, with no click. The panel counts the restores. Turn it off in Settings → Task restore after compaction.
4. **Optional, fully fresh context:** run `/clear`. The new session gets the same packet from the saved checkpoint and joins the same TokenMind conversation; the old one is archived.

The cap of 4,000 tokens applies per context window: a compaction or `/clear` starts a new window, because the old one's text is gone.

Claude Code does not let a plugin clear or start a session in the desktop app, so TokenMind never switches sessions. It can compact between turns (auto compact, off by default), and it makes sure no work is lost when a compaction happens.

You can prepare a `/clear` handoff at any time: **Prepare /clear handoff** in the panel, `/tokenmind-handoff`, or **Request handoff** in the dashboard. To call it off, use `/tokenmind-handoff cancel` or the same button. After a cancel, TokenMind does not ask again until context falls.

Rules it keeps:
- A checkpoint is claimed once: two sessions never both continue it.
- A checkpoint that fails its checksum is never injected. You are told instead.
- After compaction, text TokenMind added earlier is summarized away, so each restore stands on its own.

## Secret Shield: keys and personal data the model never reads

On by default from plugin 0.4.0 and service 0.3.0. Settings → **Secret Shield** turns it off, or turns off each kind.

1. **What it finds.** Local rules only, never a model:
   - **Secrets:** values of `*_SECRET`, `*_PASSWORD`, `*_TOKEN`, `*_KEY`, `*_DSN` and similar names in `.env`, YAML and JSON; passwords inside connection URLs; `Authorization` headers; `--password` flags; private keys; and the key formats of about 45 providers (Anthropic, OpenAI, AWS, GitHub, GitLab, Stripe, Razorpay, Google, Azure, Slack, Twilio, SendGrid, npm, Hugging Face and more).
   - **Personal (PII):** Aadhaar (Verhoeff check), PAN, voter id, passport, driving licence, email, phone, date of birth, US SSN, UK NINO, Canada SIN, public IP addresses.
   - **Financial (PFI):** card numbers (Luhn and issuer check), CVV, expiry, IBAN (mod-97), IFSC, UPI ids, bank accounts, GSTIN, TAN, demat ids, US routing numbers, crypto wallets and seed phrases.
   - **Health (PHI):** ABHA number and address, patient, UHID and record numbers, insurance ids, NHS number (checksum), US Medicare, NPI and DEA numbers, ICD-10 codes.
   - **Your own patterns:** `name = regular expression`, one per line, in Settings.
   - **In what you type or paste** (from plugin 0.4.1; Settings → "Look harder at what you type or paste"):
     - a password with no label: 10 or more characters that mix lower case, upper case and digits (or a symbol) and read as random. Hashes, ids, UUIDs and names in code are left alone;
     - credential blocks: a `Username` or `Login` line near a `Password`, `Server` or `Port` line. The user name and password are hidden whatever they look like, also when the value is on the line after its label.
   - Numbers with a weak shape (passport, account, policy) count only after a label such as `Passport no:`. Code such as `password = getPassword()` or `token: string` is left alone.
2. **Where.** Your prompt (pasted text too), attached files and context, and every tool's output, such as a `Read` of `.env`.
3. **What the model reads.** A placeholder, `⟦secret:openai_key#3⟧`. The same value always gets the same number in a project. A toast says what was hidden, and the panel's **Secret Shield** row counts it. The transcript stores the placeholder.
4. **Where the value goes.** The service keeps it encrypted (AES-256-GCM). The key is in the macOS Keychain (item "TokenMind Secret Shield"), or in `shield.key` (owner-only) elsewhere. The database holds only ciphertext and a keyed fingerprint.
5. **Using a value.** Claude writes `$(tokenmind secret get openai_key#3)` in a command, so the value is read when the command runs and never appears in the command text. If the command prints it, the output is masked again.
   - Claude Code's auto mode reviews exactly what runs, because TokenMind never rewrites a tool call.
   - A Write, Edit or command that holds a placeholder is refused. Writing it would replace the real value with the placeholder.
6. **It remembers.** A value hidden once is hidden in every later session of the project, wherever it appears: prompts, files, command output. Missed one? Run `tokenmind secret add smtp_password` in your terminal and type it; it is hidden from the next prompt on. Typing it into Claude's prompt box would send it.
7. **Your view.** `tokenmind secret list` (numbers and kinds), `tokenmind secret reveal 3` (on your own terminal only; it refuses a pipe, so no tool can use it), `tokenmind secret forget 3` or `forget --all`.
8. **When a check fails.** By default the prompt is blocked, so nothing unchecked is sent. Settings can send it unchecked instead.

**Limits.** It is a guard, not a sandbox:
- Text that matches no rule, values inside images, and a value the model rebuilds from pieces get through.
- What was sent before the shield was on stays where it went.
- A command that uses a value can send it anywhere the command reaches.
- Without the service (or in a folder that is not attached), values are hidden for the session only (`#s1`) and no command can read them back.

## What costs model tokens

| Thing | Model tokens |
|---|---|
| Hooks, daemon, dashboard, terminal commands, status line, `doctor` | **None** |
| The startup line ("TokenMind active …") | None: it is shown to you only. This is documented by Claude Code; a runtime test is still pending |
| `/tokenmind…` slash commands, the band, the panel, toasts | None: shown to you only, not sent to the model |
| MCP tools | Only when Claude calls one; results are capped at 8,000 characters |
| Memory injected into context | At most 1,500 tokens at a fresh start or resume, and at most 3,000 for the continuation after `/clear` or compaction; never more than 4,000 per context window. Estimates, shown in the panel and dashboard |

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `daemon not running` in Claude Code, or `disconnected` in the status line | `pnpm tokenmind daemon start` |
| `ev` number does not go up after a prompt | Check the plugin: `claude plugin list`, then `/hooks` inside Claude Code. Then run `pnpm tokenmind logs` and `pnpm tokenmind doctor` |
| Dashboard says it is not built | `pnpm build` |
| Dashboard link says the code expired | Links work once, within 60 seconds. Run `pnpm tokenmind dashboard` again |
| `ctx unknown` | Install the status line (see above). It also needs one reply from Claude before numbers arrive |
| `stale` next to the context % | Events continued after the last status line update. It clears after the next reply |
| `tokenmind: CLI not found` inside Claude Code | Start the daemon once from the TokenMind folder; it records where the CLI is. Or set `TOKENMIND_CLI=/path/to/TokenMind/apps/cli/src/main.ts` |
| A project shows up twice or under the wrong name | Rename or detach it in **Projects** |
| `Hook client errors` warning in doctor | Hooks failed open (Claude Code was not affected). `pnpm tokenmind logs` shows what failed |

---

## Stop, uninstall and remove data

1. Stop the service:

   ```bash
   pnpm tokenmind daemon stop
   ```

2. Remove the status line, if you installed it (this restores your previous one):

   ```bash
   pnpm tokenmind statusline uninstall --yes
   ```

3. Remove the plugin, if you installed it with Option B:

   ```bash
   claude plugin uninstall tokenmind@tokenmind
   ```

   ```bash
   claude plugin marketplace remove tokenmind
   ```

4. Delete all TokenMind data (projects, sessions, memory, logs). This cannot be undone, so export what you want to keep first, from **Projects** or **Memory**:

   ```bash
   rm -rf "$HOME/Library/Application Support/TokenMind"
   ```

---

## Where data lives and privacy

- **Data folder:** `~/Library/Application Support/TokenMind` on macOS. Change it with `TOKENMIND_HOME`.
  - `tokenmind.sqlite`: the database.
  - `auth-token`: owner-only access token.
  - `shield.key`: Secret Shield's key, on systems without the macOS Keychain (owner-only).
  - `daemon.json`: port and process id, while the service runs.
  - `install.json`: where this TokenMind folder and Node are, so the plugin can start the service.
  - `logs/`, including `hook-errors.log`.
  - `bin/`: the installed status line script.
  - `backups/`: copies of `settings.json` made before any change.
  - `demo/`: demo mode only.
- **Network:** the daemon listens on `127.0.0.1` only and needs the local token for every API call except `/api/v1/health`. Nothing is uploaded and there is no telemetry.
- **What is stored:** event metadata, such as which tool ran, on which file, and when. Prompt text, tool output and file contents are stored only as length and hash, unless you turn on indexing in Memory. Secrets are redacted before storage. Values Secret Shield hides are stored encrypted, with their key in the Keychain.
- **Your Claude Code settings:** read by `doctor`, and written only by `statusline install --yes` / `uninstall --yes`, with a backup.

---

## Development

| Script | Purpose |
|---|---|
| `pnpm dev` | Run the daemon in the foreground with reload |
| `pnpm dev:dashboard` | Vite dev server on 127.0.0.1:5173, proxying `/api` to the running daemon; open it with `pnpm tokenmind dashboard --dev` |
| `pnpm build` | Typecheck and build the dashboard |
| `pnpm typecheck` | TypeScript strict check, including the plugin scripts (code runs directly on Node; no build step) |
| `pnpm lint` | ESLint |
| `pnpm test` | Unit, API, plugin-process and integration tests (Vitest) |
| `pnpm e2e` | Build, then the Playwright dashboard tests in your installed Chrome (`TOKENMIND_E2E_CHANNEL` to change) |
| `pnpm docs:screenshots` | Regenerate the screenshots in `docs/images` from demo data |
| `claude plugin validate plugins/claude-code` | Validate the plugin manifests |

Tests use temporary data folders, fake settings files and a mock adapter. They never call Claude and never touch your real data or settings.

### Layout

```text
apps/daemon            Fastify API, hook ingest, status line telemetry, WebSocket stream
apps/dashboard         React + Vite + Tailwind dashboard (ten screens)
apps/cli               tokenmind command
packages/contracts     Zod schemas shared by every package
packages/core          state machine, context policy, settings, redaction, workspace identity, paths
packages/storage       SQLite migrations and project-scoped repositories (FTS5)
packages/adapters      provider adapter interface, native observer, mock
packages/diagnostics   doctor checks
plugins/claude-code    Claude Code plugin: hooks, status line, MCP server, commands, agents
.claude-plugin         local marketplace entry for `claude plugin install`
scripts                screenshot generator
tests/plugin           plugin scripts as real processes, installer, manifest rules
tests/integration      CLI + daemon real-process tests
tests/e2e              Playwright dashboard tests (demo data)
docs/                  capabilities, ADRs, plan, progress, images
```

### Documentation

- `TokenMind_Master_Prompt.md`: full product specification
- [docs/capabilities.md](docs/capabilities.md): verified Claude Code capabilities (what TokenMind may rely on)
- [docs/adr/](docs/adr/): architecture decisions
- [docs/implementation-plan.md](docs/implementation-plan.md), [docs/progress.md](docs/progress.md)

## Known limitations

- The plugin, status line and permanent install are tested on this machine, but not yet inside a real Claude Code session, because that uses real usage. Three things still need that test:
  - Whether the startup line stays out of the model's context.
  - Whether the status line shows in the desktop app's Code tab.
  - Whether the model reads the continuation packet after `/clear`. `/clear` itself was checked in headless Claude Code: the hooks fire and TokenMind answers with the packet.
  - `/clear` in the desktop app's Code tab.
- The service starts by itself only after it was started by hand once, and only when a Claude Code session starts.
- `PostModelSwitch` is not recorded yet. It was left out while Claude Code 2.1.220 was supported.
- Inside Claude Code the context % comes from Claude Code itself. The dashboard and `tokenmind context` still need the status line; OpenTelemetry arrives in Phase 7.
- The plugin needs Claude Code 2.1.345 or newer. Older builds reject its UI module, so they get no band, panel or commands.
- Uploading the zip in the desktop app has not been tried yet.
- The handoff needs your `/clear`. A plugin cannot clear context or start a session by itself (see [docs/capabilities.md](docs/capabilities.md)).
- Pause management is not built yet; its button is disabled, with the reason.

## License

MIT. See [LICENSE](LICENSE). Developed by Avneesh.
