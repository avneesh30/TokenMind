# ADR 0009: The service ships as the npm package `tokenmind`; the plugin stays small

Status: accepted (2026-12-13)

## Context

The TokenMind plugin records nothing without the TokenMind service (daemon, CLI, dashboard). Until now the service ran only from this repository. The plugin is going to Anthropic's public plugin directory. The directory's pre-submission checklist sets these rules:
- Every non-image file in a plugin must be under 256 KiB.
- Bundled or minified code, binaries and lockfile installs are held for a reviewer.
- A plugin needs a license, a README of at least 40 words, a privacy policy and a support contact.

The bundled daemon is about 2 MB, so it cannot live inside the plugin.

## Decision

- **The service is an npm package, `tokenmind`.**
  - `pnpm npm:build` bundles the daemon and the CLI into one readable ES module each. The output has no minifying and no runtime dependencies, and Node built-ins stay external.
  - The package also carries the dashboard and the status-line scripts. It has no install scripts.
  - Users install it once: `npm install -g tokenmind` (Node.js 24 or newer).
- **The code finds its own files through `serviceLayout()`** (`packages/core/src/layout.ts`). It tells the source checkout from the package by its own location, `lib/*.mjs` inside a package named `tokenmind`.
- **The plugin finds the service by itself.** Auto-start first uses `install.json`. If that is missing, it follows the `tokenmind` command on PATH to `<package>/lib/daemon.mjs` and checks the package name. Only files are read to find it.
  - The UI module's commands fall back to running `tokenmind` from PATH.
  - Without the service, the startup line and the commands say how to install it.
- **The plugin stays as it is**, with small, readable files and no `bin/`. Its `plugin.json` adds:
  - license MIT
  - homepage, repository, documentation, support and privacy policy URLs
  - the author's name and email
- **Public files:** `LICENSE` (MIT) and `PRIVACY.md`, which says that everything stays local and lists what is and is not stored.

## Consequences

- A public user runs two commands, plus the marketplace add or the directory listing. The service then starts by itself. Measured from a packed and installed tarball with no `install.json`: 212 ms, and the first event was recorded.
- The plugin's hooks run `node` on the plugin's own scripts. The directory may hold the plugin for a reviewer under its "scripts the validator couldn't follow" rule. That is a review, not a rejection.
- The npm package and the plugin carry separate versions (service 0.1.0, plugin 0.2.x).
- Publishing to npm and submitting to the directory are the author's own actions, from their own accounts.
