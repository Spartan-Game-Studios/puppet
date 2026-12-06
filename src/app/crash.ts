/**
 * Crash reports (Sentry) for the webview: uncaught errors and unhandled
 * rejections, with the status log as breadcrumbs. The native side is
 * src-tauri/src/crash.rs.
 *
 * - Only in builds made with VITE_SENTRY_DSN (CI secret). Without it, or with
 *   the setting off, @sentry/browser is never even loaded.
 * - `settings.crashReports` (HELP window, off by default) turns it on.
 * - No personal data: no IP/user (dataCollection off), no session replay, no
 *   performance tracing; file paths lose the user's name before sending.
 */
import type { Settings } from './settings';
import { invoke, isTauri } from './platform';
import { scrubPaths } from './help';

export const SENTRY_DSN: string | undefined = (import.meta.env.VITE_SENTRY_DSN as string | undefined) || undefined;

/** Whether this build can send crash reports at all. */
export const crashReportsAvailable = !!SENTRY_DSN;

type Holder = Settings & { crashReports?: boolean };

/** The setting (added, off, if missing). */
export function crashSetting(s: Settings): { get(): boolean; set(v: boolean): void } {
  const h = s as Holder;
  if (typeof h.crashReports !== 'boolean') h.crashReports = false;
  return { get: () => h.crashReports === true, set: (v) => (h.crashReports = v) };
}

/** Recursively scrub every string in a Sentry event. */
export function scrubEvent<T>(v: T): T {
  if (typeof v === 'string') return scrubPaths(v) as T;
  if (Array.isArray(v)) return v.map(scrubEvent) as T;
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = scrubEvent(x);
    return out as T;
  }
  return v;
}

let sentry: typeof import('@sentry/browser') | null = null;
let on = false;

/**
 * Apply the setting: start, or stop, crash reports in the webview and in
 * Rust. `environment` is e.g. "full" / "demo" / "dev".
 */
export async function applyCrashReports(enabled: boolean, release: string, environment: string): Promise<boolean> {
  if (isTauri) await invoke<boolean>('crash_reports_configure', { enabled, environment }).catch(() => false);
  if (!SENTRY_DSN) return false;
  if (enabled && !on) {
    sentry ??= await import('@sentry/browser');
    sentry.init({
      dsn: SENTRY_DSN,
      release: `vpuppet@${release}`,
      environment,
      // No user, cookies, headers or bodies; the event's user and request go too (beforeSend).
      dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [] },
      tracesSampleRate: 0,
      // Errors only: no replay, no tracing, no feedback widget.
      integrations: (defaults) => defaults.filter((i) => !/Replay|BrowserTracing|Feedback/i.test(i.name)),
      beforeSend: (e) => {
        // A placeholder IP: without one Sentry looks up the sender's IP and keeps
        // the city, even with IP storage off. 0.0.0.0 resolves to nowhere.
        e.user = { ip_address: '0.0.0.0' };
        delete e.request;
        delete e.server_name;
        return scrubEvent(e);
      },
      beforeBreadcrumb: (b) => scrubEvent(b),
    });
    on = true;
  } else if (!enabled && on && sentry) {
    await sentry.close(2000);
    on = false;
  }
  return on;
}
