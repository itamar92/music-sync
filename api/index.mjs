// Vercel entry: the whole backend (REST API, share links, Claude connector)
// runs as this one function. vercel.json rewrites /api/*, /healthz and the
// connector's OAuth paths here; Express sees the original URL and routes it.
import { createRequire } from 'node:module';
import app from '../server/src/app.js';

// Vercel has no system ffmpeg; the build installs ffmpeg-static into server/
// so the waveform sweep (server/src/audioPeaks.js) can decode tracks.
if (!process.env.FFMPEG_PATH) {
  try {
    const require = createRequire(new URL('../server/package.json', import.meta.url));
    const path = require('ffmpeg-static');
    if (path) process.env.FFMPEG_PATH = path;
  } catch {
    // Without it the sweep logs once and waveforms stay flat; nothing breaks.
  }
}

export default app;
