// After `vite build`: upload the webview's source maps to Sentry (project
// vpuppet-frontend) so players' stack traces are readable, then delete the
// .map files from dist/ so they don't ship inside the app.
//
// Runs only when SENTRY_AUTH_TOKEN is set (CI secret; see build.yml) or
// SENTRY_SOURCEMAPS=1 (local, using your `sentry auth login`). Otherwise it
// does nothing, and vite.config.ts doesn't make maps in the first place.
// Needs the Sentry CLI (`sentry`) on PATH: https://cli.sentry.dev
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const on = !!process.env.SENTRY_AUTH_TOKEN || process.env.SENTRY_SOURCEMAPS === '1';
if (!on) process.exit(0);

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const release = `vpuppet@${version}`; // matches src/app/crash.ts and src-tauri/src/crash.rs
// fileURLToPath, not .pathname: on Windows .pathname is /D:/..., which no tool can open.
const dist = fileURLToPath(new URL('../dist', import.meta.url));

let uploaded = false;
try {
  execFileSync('sentry', ['sourcemap', 'upload', dist, '--release', release], {
    stdio: 'inherit',
    env: { SENTRY_ORG: 'spartan-game-studios', SENTRY_PROJECT: 'vpuppet-frontend', ...process.env },
  });
  uploaded = true;
} catch (e) {
  // A Sentry outage or a missing CLI must not block a release: warn, ship without maps.
  console.warn(`[sentry] source map upload failed (${e.message}); the build goes on without it`);
}

let removed = 0;
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (f.endsWith('.map')) {
      rmSync(p);
      removed++;
    }
  }
};
walk(dist);
console.log(`[sentry] ${uploaded ? `uploaded ${release} source maps` : 'no upload'}; removed ${removed} .map files from dist/`);
