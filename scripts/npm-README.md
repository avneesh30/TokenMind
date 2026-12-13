# tokenmind

The TokenMind service for Claude Code: a local daemon, the `tokenmind` command and a web dashboard. The TokenMind plugin for Claude Code needs it. The plugin records sessions through hooks and shows a live panel inside Claude Code. This service stores that data and answers it.

Everything stays on your computer. The service listens on 127.0.0.1 only, stores data in a local SQLite database, and makes no model calls and no network calls of its own. See the [privacy notes](https://github.com/avneesh30/TokenMind/blob/main/PRIVACY.md).

Developed by Avneesh. MIT license.

## Requirements

- Node.js 24 or newer. TokenMind uses Node's built-in SQLite.
- Claude Code 2.1.345 or newer for the plugin. The Claude desktop app ships it.

## Install

```bash
npm install -g tokenmind
```

Then add the plugin to Claude Code:

```bash
claude plugin marketplace add avneesh30/TokenMind
claude plugin install tokenmind@tokenmind-local
```

You do not need to start the service by hand. When a Claude Code session begins and the service is not running, the plugin finds this package through the `tokenmind` command on your PATH and starts it in the background. `tokenmind daemon start` and `tokenmind daemon stop` control it by hand. To stop the plugin from starting it, set `TOKENMIND_AUTOSTART=0`.

## Commands

| Command | What it does |
|---|---|
| `tokenmind status` | Service, project and context status |
| `tokenmind doctor` | Every health check, with fixes |
| `tokenmind dashboard` | Opens the local dashboard |
| `tokenmind sessions` | Recent sessions of this folder's project |
| `tokenmind memory search <words>` | Searches this project's memory |
| `tokenmind checkpoint` | Saves a checkpoint of this session's task |
| `tokenmind handoff [cancel]` | Gets the task ready to continue after `/clear` in Claude Code, or calls that off |
| `tokenmind continuation` | Prints the continuation packet of the latest checkpoint |
| `tokenmind daemon start\|stop\|status` | Controls the service |

## Data

The data folder is `~/Library/Application Support/TokenMind` on macOS. On Linux it is `$XDG_DATA_HOME/tokenmind` (default `~/.local/share/tokenmind`). Set `TOKENMIND_HOME` to use another folder. To remove everything, stop the service, delete that folder, and run `npm uninstall -g tokenmind`.

Source, issues and full documentation: https://github.com/avneesh30/TokenMind
