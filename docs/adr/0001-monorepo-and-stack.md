# ADR 0001: Monorepo and technology stack

- Status: Accepted
- Date: 2026-12-13

## Context
The master prompt (§3) specifies Node.js LTS, TypeScript strict, pnpm workspaces, Fastify, React + Vite, Tailwind, SQLite (WAL + FTS5), Zod, WebSocket, Vitest and Playwright, targeting macOS ARM64 first.

Measured on the development machine (macOS 14.4.1, arm64): Node v24.24.0, pnpm 12.29.0, git 2.53.0, system sqlite3 3.51.2.

## Decision
- One pnpm workspace at the repository root (this folder), with `apps/*`, `packages/*` and `plugins/*` as in §3.
- ESM everywhere, TypeScript `strict`, project references for packages.
- Node 24 as the minimum runtime (`engines.node >= 24`). It is the installed LTS line.
- SQLite through the built-in `node:sqlite` module (verified in Phase 2: bundled SQLite 3.54.1 with FTS5 and WAL working on Node 24.24 arm64). No native addon to compile, no extra dependency.
- TypeScript runs directly on Node 24 (type stripping) with `erasableSyntaxOnly`, so there is no build step in development. Workspace packages export `./src/index.ts`; `tsc` only typechecks. A bundled production build comes in Phase 7 (§17).
- TypeScript 6.0 rather than 7.0: typescript-eslint 8.75 supports TypeScript below 6.1.
- No global installs. All tools are workspace dev-dependencies.

## Consequences
- Contributors need Node 24 and pnpm. `tokenmind doctor` reports the runtime version.
- The hook scripts run under the same Node runtime; their startup time is measured against the 100 ms target (§8) in Phase 4.
