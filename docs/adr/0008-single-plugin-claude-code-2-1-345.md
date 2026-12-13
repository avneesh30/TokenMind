# ADR 0008: One plugin, Claude Code 2.1.345 or newer

Status: accepted (Phase 4 follow-up, 2026-12-13)

## Context

The UI shown inside Claude Code (band, panel, toasts, check card) is a hooks module, also called a function-hook plugin or "mod". Claude Code 2.1.220's validator rejects a plugin whose `hooks.json` has only `modules`. So the UI shipped as a second plugin, `tokenmind-ui`, next to the main `tokenmind` plugin, which had to keep loading on 2.1.220.

Two plugins confused installation: two install commands, two zips, and a UI plugin that did nothing on its own. The user decided to target Claude Code 2.1.345 or newer, which is the version the Claude desktop app ships.

The markdown slash commands also cost model tokens, and they needed a `bin/` folder, which claude.ai refuses on upload.

## Decision

- **One plugin, `plugins/claude-code`**, version 0.2.0:
  - `hooks.json` keeps the classic `hooks` (the recorder) and adds `"modules": ["./register.tsx"]` (the UI).
  - `plugin.json` states `"engines": { "claude-code": ">=2.1.345" }`. Claude Code honours this from 2.1.323 and picks a fitting version on install and update.
  - The `tokenmind-ui` plugin is removed.
- **Commands come from the UI module**, not markdown files:
  - `/tokenmind-status`, `-context`, `-sessions`, `-logs`, `-memory`, `-dashboard` run the TokenMind CLI through `$.process.run`. This uses an argument vector and no shell.
  - Each answers with `isTextDisplayOnly`, so it costs zero model tokens.
  - `commands/` and `bin/` are removed, so the plugin can be uploaded as a zip (`pnpm plugin:pack`).
- **The service starts itself.**
  - At every start the daemon writes `install.json` (Node path, daemon entry, CLI path) to its data folder. The file is kept when the daemon stops.
  - When a hook finds the daemon unreachable, it starts it detached from that file. SessionStart then waits up to 1.8 s and resends the same event (same `eventId`).
  - Guards: a 30 s cooldown between attempts, `TOKENMIND_AUTOSTART=0` turns it off, and the daemon's lock prevents a second instance.
- **Doctor** warns when the `claude` on PATH is older than 2.1.345.

## Consequences

- One install command (`claude plugin install tokenmind@tokenmind`; the source was named `tokenmind-local` until 2026-12-13) and one zip.
- Claude Code older than 2.1.345 is unsupported. Its validator still passes the merged plugin: it ignores `modules` when `hooks` is present. A 2.1.220 session would record events but show no UI or commands, and this was not run.
- Slash command names change from `/tokenmind:status` to `/tokenmind-status`, and so on, and they now cost nothing.
- Measured: a SessionStart that starts the daemon took about 340 ms end to end, and the event was recorded.
- `PostModelSwitch` can be reconsidered now that 2.1.220 is not a target.
