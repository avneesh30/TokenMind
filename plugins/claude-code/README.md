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
| Band above the prompt | `TokenMind · project · #1 · ctx 22% / 80% · ev 31`, plus the current efficiency warning. **hide** removes it for the session | 0 |
| Panel | A small widget on the desktop app; `/tokenmind` opens it anywhere. Session, a context bar, memory, auto-handoff setting, startup checklist, efficiency figures, **Run checks** | 0 |
| Toasts | One "TokenMind active" per session, one efficiency warning per new finding | 0 |
| `/tokenmind-check` | Every health check as a card: PASS, WARN, FAIL, SKIP, with the fix | 0 |
| `/tokenmind-status`, `/tokenmind-context`, `/tokenmind-sessions`, `/tokenmind-logs`, `/tokenmind-memory <words>`, `/tokenmind-dashboard` | The TokenMind CLI's output, shown to you only | 0 |
| MCP server (4 tools) | `search_memory`, `get_project_context`, `list_sessions`, `record_decision`, which Claude calls when useful | What Claude reads |
| 4 agents | `tm-light` (Haiku), `tm-standard` (Sonnet), `tm-strong` (Opus), `memory-curator` (Haiku) | When used |

The UI and the commands answer with `isTextDisplayOnly` or draw in Claude Code's own UI, so their text goes into no model request.

**Only honest values are shown:**
- Context reads `unknown` until Claude's first reply reports it.
- Memory says "none injected", because memory injection arrives in Phase 5.
- Auto handoff shows its real setting.
- Later-phase checks are SKIP.
- `disconnected` means the service is not running.

## The TokenMind service starts by itself

At every start the service writes `install.json` to its data folder. It records where the repository and Node are, and stays when the service stops.

When a session starts and the service is not running, the SessionStart hook starts it in the background from that file. This takes about 0.3 s, and the first event is still recorded. Notes:
- The service must have been started once by hand (`pnpm tokenmind daemon start`) so that `install.json` exists.
- A failed attempt is retried at most every 30 s.
- If the repository moves, start it by hand once from the new place.
- Set `TOKENMIND_AUTOSTART=0` to turn this off.

## Efficiency rules

The rules are deterministic, and no model is involved.

| Finding | Rule |
|---|---|
| Repeated reads | The same file read 3 or more times in this session with the same answer, so unchanged. A read after the file changed, or of another part of it, starts a new count |
| Failures | 3 or more failed tool calls in this session |
| Context high | Context at or above the project's prepare threshold (70% by default) |

## Install

From the TokenMind repository:

```bash
claude plugin marketplace add /path/to/TokenMind
claude plugin install tokenmind@tokenmind-local
```

To upload it instead, build the zip with `pnpm plugin:pack` and use the desktop app's Plugins → Add → Upload plugin. Uploading puts a copy in your Claude workspace, so it leaves this computer.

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
