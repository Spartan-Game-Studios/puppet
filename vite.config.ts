import { defineConfig } from 'vite';

const host = process.env.TAURI_DEV_HOST;

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 5174 } : undefined,
    watch: { ignored: ['**/src-tauri/**', '**/test-assets/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Hidden maps only when they'll go to Sentry (scripts/sentry-sourcemaps.mjs uploads, then deletes them).
    sourcemap: process.env.SENTRY_AUTH_TOKEN || process.env.SENTRY_SOURCEMAPS === '1' ? 'hidden' : false,
    chunkSizeWarningLimit: 2000,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
} as any);
