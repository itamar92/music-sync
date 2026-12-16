# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Project Is

**MusicSync** — a React web app that streams music from Dropbox. An admin (the site owner) syncs Dropbox folders into playlists/collections; public visitors can browse and stream them without their own Dropbox account.

Two deployment modes exist:

- **Container mode (target)** — Docker Compose stack: nginx frontend + Express backend (`server/`) + PostgreSQL, exposed via Cloudflare (Tunnel or DNS). No Firebase. The frontend is built with `VITE_DATA_MODE=server` and talks only to `/api`. See `docs/CONTAINER_DEPLOYMENT.md`.
- **Firebase mode (legacy)** — Hosting + Functions + Firestore + Storage, project id `music-sync-99dbb`. Still the default for `npm run dev` without `VITE_DATA_MODE=server`.

## Commands

```bash
npm run dev                # Vite dev server (port 5173)
npm run build              # Production build to dist/
npm run build:production   # Build with vite.config.production.ts (chunk splitting, no sourcemaps)
npm run lint               # ESLint over .js/.jsx/.ts/.tsx
npm run typecheck          # tsc --noEmit
```

There is no test suite yet (`npm run test:ci` is a placeholder echo). Verify changes with `npm run typecheck` and `npm run lint`.

Cloud Functions have their own package: `cd functions && npm run lint`, deploy via `firebase deploy --only functions`.

Container stack: `docker compose up -d --build` (needs `.env` from `.env.docker.example`). Backend alone: `cd server && npm run dev`.

## Architecture

### Frontend (`src/`)

Entry: `src/main.tsx` → `src/App.tsx` (thin wrapper) → `src/AppRouter.tsx`, which splits the app into two worlds:

- **Public app** (`src/PublicApp.tsx`) — routes `/`, `/collection/:id`, `/playlist/:id`, `/public`. No login required; streams via server-managed Dropbox tokens.
- **Admin dashboard** (`src/AdminDashboard.tsx`) — route `/admin/*`, gated by Firebase Auth + the `useAdminRole` hook (admin role stored in Firestore). Admin components live in `src/components/admin/` (collection/playlist/folder-sync management, settings).

Shared UI is in `src/components/` and `src/components/shared/`. `GlobalAudioPlayer.tsx` + `useAudioPlayer.ts` implement the persistent player.

### Services layer (`src/services/`)

This is where most logic lives; components should go through services rather than hitting APIs directly:

- `dropboxService.ts` (~1000 lines) — all Dropbox SDK interaction: OAuth (PKCE, see `utils/pkce.ts`), folder listing, track fetching, temporary stream links.
- `tokenManager.ts`, `tokenEncryption.ts`, `keyRotation.ts`, `authErrorHandler.ts` — encrypted Dropbox token storage/refresh (AES-GCM, see `SECURE_ENCRYPTION_USAGE.md`).
- `publicTokenService.ts` / `publicDataService.ts` — how anonymous visitors get access: tokens are stored server-side (Firestore) and refreshed by the scheduled `refreshPublicTokens` function.
- `databaseService.ts` — Firestore reads/writes (collections, playlists, folder syncs); `localDataService.ts` is the legacy localStorage fallback.
- `cachedTrackService.ts`, `playlistPreloader.ts` — caching/preloading of track metadata and stream URLs.
- `firebase.ts` — Firebase app/auth/firestore initialization.
- `apiService.ts` — client for the Cloud Functions HTTP API.

### Container backend (`server/`)

Express + Postgres backend for container mode (Node 22, ESM):

- `src/dropbox.js` — server-side Dropbox client: single-flight token refresh shared via Postgres, proactive keepalive refresh, backoff+jitter retries, 401 replay. The only Dropbox credential is `DROPBOX_REFRESH_TOKEN` (env).
- `src/streamLinks.js` — memory→Postgres cache of Dropbox temporary links (~4h validity); audio is never proxied, the browser streams from Dropbox directly.
- `src/audioDuration.js` / `src/durationBackfill.js` — Dropbox reports no duration, so tracks are inserted at `duration_seconds = 0`. The sweep measures them by range-reading a few blocks of each file through its temporary link (music-metadata over a Blob-alike); it runs on startup and after every sync, caps retries per track, and never overwrites a duration a listener's browser already reported.
- `src/audioPeaks.js` / `src/peaksBackfill.js` — real waveforms. After each duration sweep, ffmpeg (installed in the backend image) decodes every Dropbox track once from its temporary link and stores a 200-bucket loudness envelope in `tracks.peaks` (0–100); a new file revision clears it. Tracks expose it as `peaks`, and `components/nocturne/Waveform.tsx` draws a flat placeholder until it exists. Only cover art keeps the name-hashed decorative waveform.
- `src/routes/public.js` — implements the exact REST contract `src/services/publicDataService.ts` expects (`/api/public/collections|playlists|stream|streams`). Stream endpoints only serve paths that belong to a public playlist.
- `src/routes/admin.js` — JWT login (env-configured admin), collection/playlist CRUD, `POST /sync-folder` (Dropbox folder → playlist + tracks).
- `src/migrations/*.sql` — applied automatically on boot.
- `src/mcp/` — optional Claude connector (on only when `PUBLIC_BASE_URL` is set). `index.js` mounts the MCP SDK's OAuth router at the site root (`/authorize`, `/token`, `/register`, `/revoke`, `/.well-known/oauth-*`) plus `POST /mcp`; `oauthProvider.js` stores clients, codes and tokens (hashed) in Postgres and approves sign-ins with the admin email and password; `tools.js` holds the playlist tools. It deliberately has no delete tools.
- `src/listenerLinks.js` — editable playlists. When the admin turns on `playlists.is_editable` ("Listeners can add songs" in the playlist editor), anyone who can see the playlist, on the public site (`POST /api/public/playlists/:id/links`) or through a share link (`POST /api/public/share/:token/playlists/:id/links`), can append one YouTube or Google Drive link at a time, rate-limited per IP. Other URL kinds stay admin-only. Rows are flagged `tracks.added_by_listener`. The form is `src/public/ListenerLinkForm.tsx`.
- `src/externalSources.js` — playlist items that are not Dropbox files (YouTube, Google Drive, direct https links). Their `file_path` is a synthetic `ext:<kind>:<id>` key and `source_type` is not `dropbox`, so stream endpoints and the duration sweep skip them; the player plays them from `source_url` (`src/utils/externalSources.ts`, `components/player/YouTubeEmbed.tsx`). Google Drive files are the exception: Google answers 403 to hot-linked `<audio>` requests, so in server mode they play through `GET /api/public/drive/:id` (`src/driveProxy.js`), which fetches the file cookie-less from drive.usercontent.google.com, gets past the virus-scan page, and relays it with Range support. Only ids saved as `ext:gdrive:` tracks are served. The duration and waveform sweeps measure Drive tracks too, reading them through `resolveDriveUrl` in the same file.

The frontend switches between Firebase and this backend via `VITE_DATA_MODE` (`src/services/dataMode.ts`); server-mode branches live in `PublicApp.tsx`, `shared/PlaylistView.tsx`, and `useAudioPlayer.ts`. In server mode `/admin` renders `src/admin/ServerAdminDashboard.tsx` (JWT login via `src/services/adminApiService.ts`) instead of the Firebase dashboard, `src/services/firebase.ts` skips initialization (exports are null), and Firebase auth state must be read via `hooks/useOptionalUser.ts` — never call `useAuthState(auth)` directly in components that render in server mode.

### Firebase backend (`functions/`) — legacy mode

Firebase Cloud Functions (Node 22, CommonJS, Google ESLint style):

- `index.js` — main codebase: callable functions (`syncDropboxFolder`, `getDropboxStreamLink`, `validateDropboxToken`, `listDropboxFolders`, `getTrackDuration`), scheduled jobs (`refreshPublicTokens`, `cleanupExpiredSyncs`), `dropboxWebhook`, and an Express `api` onRequest handler.
- `publicApi.js` — unauthenticated endpoints for public playback (`listFolders`, `getTracks`, `getStreamUrl`, `status`).
- `api.js` — older Express API variant.

### Data

- **Firestore** is the live database (rules in `firestore.rules`, indexes in `firestore.indexes.json`). Data model: users (with admin role), collections → playlists → tracks, folder syncs, public config/tokens.
- **Data Connect** (`dataconnect/`, PostgreSQL GraphQL schema) exists with a generated client in `dataconnect-generated/` (`@firebasegen/default-connector`), but Firestore is what the services actually use. `docs/DATABASE_SCHEMA.md` documents the intended relational schema.

### Config & deployment

- Env vars are Vite-style `VITE_*` in `.env.local` (Dropbox app key/secret, Firebase config). Never commit real secrets.
- `firebase.json` defines hosting targets `default` (production) and `staging`, functions, Firestore, storage, and App Hosting (`apphosting.yaml`).
- CI: `.github/workflows/deploy-production.yml`. `DEPLOYMENT.md` covers the full deploy process; `deploy.config.js` and `scripts/verify-deployment.js` support it.

## Repo Quirks

- `dropbox-music-sync.tsx` at the repo root is an old single-file prototype of the whole app — not imported anywhere; don't extend it.
- Root-level scripts `generate-refresh-token.js`, `quick-token-exchange.js`, `test-token.js`, `quick-fix.js`, and `debug-dropbox.html` are one-off Dropbox OAuth debugging utilities.
- `README-Backend.md` describes an older Express backend design; the actual container backend now lives in `server/` (see above).
- There are duplicate Toast implementations (`components/Toast.tsx` vs `components/ui/Toast.tsx`, same for ToastContainer) — check which one a given import uses.
- The public/anonymous playback path (public tokens + `publicApi.js`) is the most sensitive area: changes to token handling can break the public site even when the admin flow still works.

## Docs Worth Reading

- `README.md` — feature overview and Dropbox app setup.
- `SETUP_REFRESH_TOKEN.md` — how the long-lived Dropbox refresh token is provisioned.
- `SECURE_ENCRYPTION_USAGE.md` — token encryption design.
- `docs/DATABASE_SCHEMA.md` — target relational schema.
- `DEPLOYMENT.md` — Firebase deploy runbook (legacy mode).
- `docs/CONTAINER_DEPLOYMENT.md` — container deploy runbook (Windows Docker + Cloudflare).
