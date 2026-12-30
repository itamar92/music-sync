// Apply pending migrations and exit. Vercel runs this at build time, because a
// function has no boot step to do it in. Prefers the direct (unpooled)
// connection when the host provides one, since migrations hold transactions.
if (process.env.DATABASE_URL_UNPOOLED) {
  process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;
}

if (!process.env.DATABASE_URL) {
  console.error('[migrate] DATABASE_URL is not set');
  process.exit(1);
}

const { migrate, pool, waitForDatabase } = await import('../src/db.js');

try {
  await waitForDatabase({ attempts: 10, delayMs: 2000 });
  await migrate();
  console.log('[migrate] done');
} finally {
  await pool.end();
}
