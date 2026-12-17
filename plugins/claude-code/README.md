<img src="assets/logo-128.png" alt="TokenMind logo" width="64">

# TokenMind plugin for Claude Code

Developed by Avneesh.

TokenMind is a local context, memory and session manager for Claude Code. This plugin records what happens in each session to the TokenMind service on your computer, and shows a small live UI inside Claude Code. Nothing leaves your machine, and it uses no model tokens except where noted below.

It needs **Claude Code 2.1.345 or newer** (`"engines": { "claude-code": ">=2.1.345" }`); the Claude desktop app ships it. It also needs the TokenMind service, which lives in the TokenMind repository (see its README).

## What it adds

| Part | What it does | Model tokens |
|---|---|---|
| 10 hooks | Send each event (session start and end, prompt, tool use, tool failure, compaction, subagents, stop) to the local service. Silent; they never block Claude Code | 0 |
| Startup line | `TokenMind active · project · session #1 (startup) · …`, shown to you only | 0 |
| Band above the prompt | `TokenMind · project · #1 · ctx 22% / 80% · ev 31`, plus the current efficiency warning. **hide** removes it for this session; `/tokenmind` or **Show band** in the panel brings it back | 0 |
| Panel | A small widget on the desktop app; `/tokenmind` opens it anywhere. Session, a context bar, memory, handoff state and button, startup checklist, efficiency figures, **Run checks** | 0 |
| Toasts | One "TokenMind active" per session, one efficiency warning per new finding | 0 |
| `/tokenmind-check` | Every health check as a card: PASS, WARN, FAIL, SKIP, with the fix | 0 |
| `/tokenmind-status`, `/tokenmind-context`, `/tokenmind-sessions`, `/tokenmind-logs`, `/tokenmind-memory <words>`, `/tokenmind-ledger`, `/tokenmind-floor`, `/tokenmind-dashboard` | The TokenMind CLI's output, shown to you only | 0 |
| `/tokenmind-handoff [cancel]`, `/tokenmind-checkpoint`, `/tokenmind-continuation` | Get the task ready to continue after `/clear` (or call that off), save a checkpoint now, show the continuation packet | 0 |
| Secret Shield | Keys, passwords and personal, financial or health data in your prompts, attached files and tool output reach Claude as a placeholder (`⟦secret:openai_key#3⟧`); the value stays encrypted on your computer. A command uses it with `$(tokenmind secret get openai_key#3)`. A write that holds a placeholder is refused | 0 (it removes text) |
| MCP server (4 tools) | `search_memory`, `get_project_context`, `list_sessions`, `record_decision`, which Claude calls when useful | What Claude reads |
| 4 agents | `tm-light` (Haiku), `tm-standard` (Sonnet), `tm-strong` (Opus), `memory-curator` (Haiku) | When used |

The UI and the commands answer with `isTextDisplayOnly` or draw in Claude Code's own UI, so their text goes into no model request.

**Only honest values are shown:**
- Context reads `unknown` until Claude's first reply reports it.
- Memory says how many records TokenMind injected at the start, with the token estimate, or "none injected".
- Handoff says what TokenMind did: "Watching · restores after compaction", "Checkpoint ready", "Restored after 2 compactions" or "Continued from checkpoint". TokenMind never switches sessions by itself.
- Later-phase checks are SKIP.
- `disconnected` means the service is not running.

## Continuing a task after compaction or `/clear`

TokenMind checks context at the end of each turn, using the figure Claude Code itself reports. No model is called.
1. At 70% it saves a checkpoint built from what was recorded: the task list, files changed, recent test results, unresolved errors, git state and recorded decisions. At 80% it saves it again.
2. **Nothing to click:** when Claude Code compacts (by itself near the limit, or with `/compact`), TokenMind gives the session its task back right after. The packet is at most 3,000 tokens (an estimate) and carries pinned project memory. It happens after every compaction.
3. **Optional, auto compact:** turn on Settings → Auto compact at the handoff threshold in the dashboard (off by default). Then TokenMind compacts the conversation itself when a turn ends at 80%, and the task comes back right after. It runs once per rise past 80%. Compaction uses model tokens, as Claude Code's own does.
4. **For a fully fresh context**, run `/clear`. The new session gets the same packet from the saved checkpoint in the same TokenMind conversation, and the old session is archived.

**Prepare /clear handoff** in the panel or `/tokenmind-handoff` saves a checkpoint for `/clear` at any time. `/tokenmind-handoff cancel` calls it off.

A damaged checkpoint is never injected. TokenMind tells you instead, and the checkpoint stays in the dashboard under Tasks.

## The TokenMind service starts by itself

The plugin needs the TokenMind service (daemon, CLI and dashboard). Install it once with `npm install -g tokenmind`, which needs Node.js 24 or newer.

When a session starts and the service is not running, the SessionStart hook starts it in the background. It looks for the service in two places:
1. `install.json` in the data folder, written at each start. It records where the service and Node are, and stays when the service stops.
2. The `tokenmind` command on your PATH, from the npm package. Only files are looked at; nothing is run to find it.

This takes about 0.2–0.3 s, and the first event is still recorded. Notes:
- If neither place has it, the startup line says how to install it, and Claude Code continues normally.
- A failed attempt is retried at most every 30 s.
- Set `TOKENMIND_AUTOSTART=0` to turn this off.

## Efficiency rules

The rules are deterministic, and no model is involved.

| Finding | Rule |
|---|---|
| Repeated reads | The same file read 3 or more times in this session with the same answer, so unchanged. A read after the file changed, or of another part of it, starts a new count |
| Failures | 3 or more failed tool calls in this session |
| Context high | Context at or above the project's prepare threshold (70% by default) |

## Install

1. Install the service:
   ```bash
   npm install -g tokenmind
   ```
2. Add the marketplace:
   ```bash
   claude plugin marketplace add avneesh30/TokenMind
   ```
3. Install the plugin:
   ```bash
   claude plugin install tokenmind@tokenmind
   ```

From a local checkout instead, add the folder: `claude plugin marketplace add /path/to/TokenMind`.

To upload it in the desktop app, build the zip with `pnpm plugin:pack`, then use Plugins → Add → Upload plugin. Uploading puts a copy in your Claude workspace, so it leaves this computer.

Privacy: [PRIVACY.md](https://github.com/avneesh30/TokenMind/blob/main/PRIVACY.md). Developed by Avneesh, MIT license.

## Development

```bash
claude plugin validate plugins/claude-code   # Claude Code 2.1.345+
claude plugin test plugins/claude-code       # the UI module's tests
pnpm exec tsc -p plugins/claude-code          # needs .claude-plugin/types/claude-code/, which Claude Code writes when it loads the plugin
pnpm test                                     # hook client, status line, MCP server, auto-start, UI logic
```

| Folder | Contents |
|---|---|
| `hooks/hooks.json` | The 10 hooks and the UI module |
| `hooks/register.tsx`, `hooks/model.ts` | The UI module and its pure logic |
| `types/index.d.ts` | Data shapes and the UI's `$.state` contract |
| `scripts/` | Hook client, status line, MCP server, shared helpers |
| `agents/` | Model-tier subagents |
| `assets/logo.svg` | The logo source. `pnpm docs:brand` renders `assets/logo-128.png` (drawn in the panel and the check card on the desktop app) and `.claude-plugin/icon.png` (the plugin icon, 1024 px) |
