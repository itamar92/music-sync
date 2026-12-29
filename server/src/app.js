// The MusicSync Express app: REST API, share links and the Claude connector.
// Used by the container entry (index.js) and by the Vercel function
// (api/index.mjs), so nothing here may start timers or listen on a port.
import express from 'express';
import { query } from './db.js';
import { tokenStatus } from './dropbox.js';
import { scheduleDurationBackfill } from './durationBackfill.js';
import { mountMcp } from './mcp/index.js';
import { pruneOAuth } from './mcp/oauthProvider.js';
import adminRoutes from './routes/admin.js';
import publicRoutes from './routes/public.js';
import shareRoutes from './routes/share.js';
import { pruneExpired } from './streamLinks.js';

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const app = express();
app.disable('x-powered-by');
// Behind nginx and the Cloudflare tunnel.
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

// Same-origin in production (nginx serves both); this only opens the door for a
// local `npm run dev` frontend when ALLOWED_ORIGINS is set explicitly.
if (ALLOWED_ORIGINS.length > 0) {
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      // PUT is in here for the track-order routes. Production is same-origin
      // through nginx and never preflights, so leaving it out went unnoticed —
      // it only ever broke reordering against a local `npm run dev` frontend.
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
}

app.get('/healthz', (_req, res) => res.type('text').send('ok'));

app.get('/api/status', async (_req, res) => {
  const dropbox = await tokenStatus();
  let database = false;
  try {
    await query('SELECT 1');
    database = true;
  } catch (err) {
    console.error('[status] database check failed:', err.message);
  }

  res.status(database && dropbox.hasToken ? 200 : 503).json({
    ok: database && dropbox.hasToken,
    database,
    hasToken: dropbox.hasToken,
    dropbox,
    uptimeSeconds: Math.round(process.uptime()),
  });
});

// Share links mount ahead of the public router so a token can never be read as
// a public collection id, and so the share rate limiter only sees share traffic.
app.use('/api/public/share', shareRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/admin', adminRoutes);

// Daily housekeeping for hosts without a long-running process (Vercel Cron).
// The container does the same work on its own timers, so this stays off
// unless CRON_SECRET is set. Vercel Cron sends it as a Bearer token.
app.get('/api/cron/maintenance', async (req, res, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.get('authorization') !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    await Promise.all([pruneExpired(), pruneOAuth()]);
    // Catches any track a sync left at 0:00 or without a waveform because
    // the function timed out before the sweep finished.
    scheduleDurationBackfill('daily cron');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// The Claude connector (/mcp and its OAuth endpoints). Off without PUBLIC_BASE_URL.
mountMcp(app);

app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars -- Express needs the 4-arg signature.
app.use((err, req, res, _next) => {
  console.error('[error]', err);
  // Errors raised with a message written for the person who pressed the button
  // say so explicitly, and are the only ones passed through verbatim.
  if (err.expose) {
    return res.status(err.status || 502).json({ error: err.message });
  }
  if (err.dropbox) {
    // Detail is actionable for the admin (bad/expired refresh token, rate limit)
    // but must not leak upstream internals to the public site.
    const isAdmin = req.path.startsWith('/api/admin');
    return res.status(502).json({
      error: isAdmin ? err.message : 'Track temporarily unavailable',
    });
  }
  res.status(500).json({ error: 'Internal server error' });
});


export default app;
