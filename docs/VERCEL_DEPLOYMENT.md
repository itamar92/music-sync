# Vercel deployment

The same app as container mode, hosted on Vercel instead of the Windows box:

- The Vite build is served as static files (`dist/`), built with `VITE_DATA_MODE=server`.
- The whole Express backend runs as one function, `api/index.mjs`, which imports
  `server/src/app.js`. `vercel.json` rewrites `/api/*`, `/healthz` and the Claude
  connector's paths (`/mcp`, `/authorize`, `/token`, `/register`, `/revoke`,
  `/oauth/*`, `/.well-known/oauth-*`) to it; everything else falls back to the SPA.
- The database is Neon Postgres (Frankfurt), attached through the Vercel
  integration, which provides `DATABASE_URL` and `DATABASE_URL_UNPOOLED`.
- Migrations run at build time (`server/scripts/migrate.js`), not on boot.
- Functions run in `fra1` with a 300 s limit.

## What changes compared to the container

| Container | Vercel |
| --- | --- |
| Token keepalive loop | Not needed: the token is refreshed on demand and shared through Postgres |
| Hourly prune of stream links and OAuth rows | Daily Vercel Cron, `GET /api/cron/maintenance` (needs `CRON_SECRET`) |
| Duration and waveform sweeps after a sync | Same code, kept alive with `waitUntil` until the function timeout; the daily cron picks up whatever was left |
| System ffmpeg | `ffmpeg-static`, installed only in the Vercel build (`FFMPEG_PATH`) |

`@vercel/functions` and `ffmpeg-static` are installed with `--no-save` in the Vercel
install step, so the container image and its lockfile are untouched.
`server/src/platform.js` loads `@vercel/functions` only when `VERCEL` is set.

## Environment variables

Set on the Vercel project (Production and Preview):

- `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN`
- `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` (or `ADMIN_PASSWORD`)
- `PUBLIC_BASE_URL` (the site's https address; turns on the Claude connector)
- `MCP_ALLOWED_REDIRECT_HOSTS` (optional)
- `CRON_SECRET` (any long random string)
- `DATABASE_URL`, `DATABASE_URL_UNPOOLED` come from the Neon integration.

## Moving the data

`.github/workflows/copy-data-to-neon.yml` (run it by hand, type `COPY`) dumps the
live Postgres on smart-home over the deploy Tailscale/SSH connection, restores it
into Neon (replacing what is there), and compares every table's row count and
content checksum on both sides. It needs one extra repository secret,
`NEON_DATABASE_URL`, set to the project's `DATABASE_URL_UNPOOLED`. It can be run
again right before switching the domain, to pick up the latest changes.
