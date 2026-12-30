// MusicSync container-mode backend: Express + Postgres + server-side Dropbox.
// The Express app itself lives in app.js, so Vercel can serve the same app as a
// function (api/index.mjs). This file is the long-running container entry: it
// migrates, keeps the Dropbox token warm and runs the periodic jobs.
import app from './app.js';
import { migrate, pool, waitForDatabase } from './db.js';
import { isConfigured, startKeepalive } from './dropbox.js';
import { scheduleDurationBackfill } from './durationBackfill.js';
import { pruneOAuth } from './mcp/oauthProvider.js';
import { pruneExpired } from './streamLinks.js';

const PORT = Number(process.env.PORT) || 8080;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

async function start() {
  await waitForDatabase();
  await migrate();

  if (!isConfigured()) {
    console.warn(
      '[startup] Dropbox refresh token missing — the site will load but cannot stream. ' +
      'Set DROPBOX_REFRESH_TOKEN (see SETUP_REFRESH_TOKEN.md).',
    );
  }
  startKeepalive();

  const prune = setInterval(() => { pruneExpired(); pruneOAuth(); }, PRUNE_INTERVAL_MS);
  prune.unref?.();

  // Catches every track that has been sitting at 0:00 — the whole library on
  // the first boot after migration 007, then only whatever the last sync added
  // and the process died before measuring. Deliberately not awaited: the site
  // serves fine while durations are still filling in.
  scheduleDurationBackfill('startup');

  const server = app.listen(PORT, () => console.log(`[startup] listening on :${PORT}`));

  const shutdown = (signal) => {
    console.log(`[shutdown] ${signal}`);
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('[startup] failed:', err);
  process.exit(1);
});
