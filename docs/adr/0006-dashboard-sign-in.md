# ADR 0006: Dashboard sign-in and serving

Status: accepted (Phase 3)

## Context

The dashboard runs in a browser and talks to the local daemon on 127.0.0.1. Every API call needs the local token (§14), but the long-lived token must never appear in a URL, browser history, a log or JavaScript-readable storage. Any website the user visits can send requests to localhost, and DNS rebinding can make a hostile page look like it is on localhost.

## Decision

- The daemon serves the built dashboard (`apps/dashboard/dist`) itself, so the page and the API share one origin. No CORS is enabled.
- `tokenmind dashboard` asks the daemon for a one-time code (`POST /api/v1/auth/bootstrap`, token required) and opens `http://127.0.0.1:<port>/#auth=<code>`. The code is in the URL fragment, which browsers never send to the server, so it never reaches a log. It expires in 60 seconds and works once.
- The page exchanges the code (`POST /api/v1/auth/exchange`) for a random session id in an `HttpOnly; SameSite=Strict; Path=/` cookie (12 hours, in daemon memory only, so a daemon restart signs the browser out), then removes the fragment from the address bar.
- API requests are accepted with either the bearer token (CLI, plugin) or a valid session cookie (dashboard). Cookie-authenticated writes must carry an `Origin` equal to the daemon's own origin or an allow-listed one; the loopback `Host` check stays in front of everything.
- The WebSocket still uses single-use tickets, now requested with the cookie.
- Dashboard files are public (they contain no data) and are served with a strict CSP: `script-src 'self'`, `style-src 'self'`, `connect-src 'self' ws://<host>`, no inline script or style, `frame-ancestors 'none'`.
- Hash routing (`#/memory`) keeps every screen on the single served `index.html`.

## Consequences

- Opening the dashboard always goes through the CLI. A bookmarked URL shows a sign-in screen that explains this.
- The Vite dev server proxies `/api` to the daemon and rewrites `Origin` to the daemon's origin; `tokenmind dashboard --dev` opens it signed in.
- Demo data lives in a separate data directory marked with a `DEMO` file; the daemon reports `demo: true` and the dashboard shows a banner on every screen.
