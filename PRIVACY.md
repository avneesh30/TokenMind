# TokenMind privacy notes

TokenMind is developed by Avneesh and released under the MIT license. These notes cover the TokenMind plugin for Claude Code and the `tokenmind` service it uses (the npm package `tokenmind`, or this repository).

## Summary

TokenMind keeps everything on your own computer. It sends nothing to the developer or to any other server. It has no analytics, no telemetry and no account.

## What it records

The plugin's hooks send each Claude Code event to the TokenMind service on your computer. Events include session start, prompts, tool calls, compaction, stop and session end. The service stores them in a SQLite database in its data folder:

- macOS: `~/Library/Application Support/TokenMind`
- Linux: `$XDG_DATA_HOME/tokenmind` (default `~/.local/share/tokenmind`)
- Another folder, if you set `TOKENMIND_HOME`

The service stores **metadata by default**: event names and times, session and project identifiers, the project folder path, tool names, file paths, short commands, search patterns, and the short task titles Claude writes in its own task list (used for checkpoints).

- File contents, prompts, Claude's replies and tool output are **not stored**. Only their length and a SHA-256 hash are kept. The hash lets TokenMind notice a file read again unchanged.
- If you turn on transcript indexing in Settings, prompts and replies are stored too, redacted and shortened.

Values that look like secrets are redacted before storage: API keys, tokens, passwords, and lines from `.env` files. Redaction lowers the risk but does not guarantee that every secret is caught.

Context figures come from Claude Code itself: the status line, and the local context breakdown that Claude Code gives plugins. Reading them sends nothing anywhere.

## Checkpoints

When context runs high, or when you ask, TokenMind saves a checkpoint of the session from those records and from `git` (branch, HEAD, changed paths). No model writes it. A fresh session of the same conversation can receive it as a bounded continuation packet. Checkpoints stay in the local database like everything else.

## Secret Shield

Secret Shield finds keys, passwords and personal, financial and health data with local rules, before Claude reads a prompt, an attached file or a tool's output. Claude reads a placeholder instead.

- The real values are kept in the local database as AES-256-GCM ciphertext. Their key is in the macOS Keychain (item "TokenMind Secret Shield"), or in an owner-only `shield.key` file on other systems.
- A value is decrypted only for `tokenmind secret get` (in a command), `tokenmind secret reveal` (on your terminal), to mask a command's output, and for the plugin, which keeps the project's values in memory while a session runs so that it hides them wherever they appear.
- `tokenmind secret forget --all`, or removing the project, deletes them.
- Nothing leaves your computer.

## Network

- The service listens on `127.0.0.1` only. Every request needs a local token that is readable by your user account only.
- TokenMind makes **no model calls** and **no network calls** of its own.
- The dashboard is a local web page served by the service. It loads nothing from the internet.

## What enters Claude's context

TokenMind adds text to Claude's context only in one case: bounded memory or continuation packets at session start, once that feature is on. Secret Shield only takes text away: it swaps a found value for a placeholder. Their size is capped and each injection is recorded. Everything else TokenMind shows (the startup line, band, panel and `/tokenmind-…` commands) is shown to you only and is not sent to the model.

## Your control

- See and search everything that is stored in the dashboard or with the `tokenmind` command.
- Edit, pin, invalidate or delete memory records in the dashboard.
- Export a project's data from the dashboard.
- To remove everything:
  1. Stop the service with `tokenmind daemon stop`.
  2. Delete the data folder.
  3. Uninstall the plugin and the npm package.

## Children

TokenMind is a developer tool. It is not directed at children.

## Contact

Avneesh · avneesh.kumar10@gmail.com

Issues and requests: https://github.com/avneesh30/TokenMind/issues
