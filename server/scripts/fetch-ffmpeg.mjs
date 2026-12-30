// npm no longer runs install scripts it hasn't been told to trust, so
// ffmpeg-static arrives without its binary. Run its own download step, then
// check the binary is there. Used only by the Vercel install step.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

const require = createRequire(new URL('../package.json', import.meta.url));
const pkgDir = dirname(require.resolve('ffmpeg-static/package.json'));
const binary = require('ffmpeg-static');

if (!existsSync(binary)) {
  execFileSync(process.execPath, ['install.js'], { cwd: pkgDir, stdio: 'inherit' });
}
if (!existsSync(binary)) {
  console.error('[ffmpeg] download failed; waveforms will stay flat on this deployment');
} else {
  console.log(`[ffmpeg] ready at ${binary}`);
}
