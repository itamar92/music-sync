// Hooks for running as a Vercel function. @vercel/functions is installed only
// in the Vercel build (see vercel.json), so it is loaded lazily and everything
// here is a no-op in the container.
let vercel = null;
if (process.env.VERCEL) {
  try {
    vercel = await import('@vercel/functions');
  } catch (err) {
    console.warn('[platform] @vercel/functions not available:', err.message);
  }
}

/**
 * Keep the function alive until `promise` settles (up to its timeout). Without
 * this, Vercel freezes the instance as soon as the response is sent and any
 * fire-and-forget work stops halfway.
 */
export function keepAlive(promise) {
  if (typeof vercel?.waitUntil === 'function') vercel.waitUntil(promise);
  return promise;
}

/** Let Vercel close a pool's idle connections before suspending the instance. */
export function attachPool(pool) {
  if (typeof vercel?.attachDatabasePool === 'function') vercel.attachDatabasePool(pool);
}
