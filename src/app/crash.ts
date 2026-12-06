/**
 * Crash reports (Sentry) for the webview: uncaught errors and unhandled
 * rejections. The native side is src-tauri/src/crash.rs; the controls are in
 * SETTINGS (src/app/privacy.ts), and the first start asks.
 *
 * - Only in builds made with VITE_SENTRY_DSN (CI secret). Without it, or with
 *   crash reports off, @sentry/browser is never even loaded.
 * - What goes with an error is the user's choice (CrashPrefs): system details,
 *   the recent log, and anonymous usage sessions can each be turned off.
 * - Never: models, images, camera frames, IP address (a 0.0.0.0 placeholder
 *   stops Sentry deriving a location), cookies, headers, session replay or
 *   performance tracing; file paths lose the user's name before sending.
 */
import type { Settings } from './settings';
import { invoke, isTauri } from './platform';
import { scrubPaths } from './help';

export const SENTRY_DSN: string | undefined = (import.meta.env.VITE_SENTRY_DSN as string | undefined) || undefined;

/** Whether this build can send crash reports at all. */
export const crashReportsAvailable = !!SENTRY_DSN;

/** What the user lets VPuppet send (settings.crash). */
export interface CrashPrefs {
  /** Send crash reports at all: the error, its stack trace and VPuppet's version. */
  enabled: boolean;
  /** With each error: OS and version, CPU, GPU, language and time zone. */
  system: boolean;
  /** With each error: VPuppet's recent status log (user names taken out of paths). */
  log: boolean;
  /** One anonymous "started / crashed" ping per launch, for crash-free stats. */
  sessions: boolean;
  /** The start-up question was answered with "don't ask again". */
  asked: boolean;
}

export const DEFAULT_CRASH: CrashPrefs = { enabled: false, system: true, log: true, sessions: true, asked: false };

type Holder = Settings & { crash?: Partial<CrashPrefs>; crashReports?: boolean };

/**
 * The prefs, filled in on `s` if missing. A file from before SETTINGS had a
 * single `crashReports` box: on means the user already chose, so don't ask.
 */
export function crashPrefs(s: Settings): CrashPrefs {
  const h = s as Holder;
  if (!h.crash || typeof h.crash !== 'object') {
    const legacy = h.crashReports === true;
    h.crash = { ...DEFAULT_CRASH, enabled: legacy, asked: legacy };
  }
  for (const k of Object.keys(DEFAULT_CRASH) as (keyof CrashPrefs)[]) {
    if (typeof h.crash[k] !== 'boolean') h.crash[k] = DEFAULT_CRASH[k];
  }
  delete h.crashReports;
  return h.crash as CrashPrefs;
}

/** Ask at start-up? Only in a build that can send, until "don't ask again". */
export function shouldAskAtStart(p: CrashPrefs, available = crashReportsAvailable): boolean {
  return available && !p.asked;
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

type SentryEvent = { user?: unknown; request?: unknown; server_name?: unknown; contexts?: Record<string, unknown>; breadcrumbs?: unknown[] };

/**
 * What leaves with an event, by the prefs: no user, request or host name ever;
 * contexts only with `system` (plus `vpuppet`, the app's own system summary);
 * breadcrumbs only with `log`; every string scrubbed.
 */
export function shapeEvent<E extends SentryEvent>(e: E, p: CrashPrefs, system: Record<string, unknown> | null): E {
  // A placeholder IP: without one Sentry looks up the sender's IP and keeps
  // the city, even with IP storage off. 0.0.0.0 resolves to nowhere.
  e.user = { ip_address: '0.0.0.0' };
  delete e.request;
  delete e.server_name;
  if (p.system) {
    if (system) e.contexts = { ...e.contexts, vpuppet: system };
  } else delete e.contexts;
  if (!p.log) delete e.breadcrumbs;
  return scrubEvent(e);
}

/** Integrations to drop: never replay, tracing or the feedback widget; by the prefs, sessions, locale and breadcrumbs. */
export function dropIntegration(name: string, p: CrashPrefs): boolean {
  if (/Replay|BrowserTracing|Feedback/i.test(name)) return true;
  if (!p.sessions && /BrowserSession/i.test(name)) return true;
  if (!p.system && /CultureContext/i.test(name)) return true;
  if (!p.log && /^(Breadcrumbs|Console)$/.test(name)) return true;
  return false;
}

let sentry: typeof import('@sentry/browser') | null = null;
/** The prefs the running client was started with (null: not running). */
let running: string | null = null;

/**
 * Apply the prefs: start, restart (prefs changed) or stop crash reports in the
 * webview and in Rust. `environment` is e.g. "full" / "demo" / "dev";
 * `system` is the summary sent as the `vpuppet` context when allowed.
 */
export async function applyCrashReports(
  p: CrashPrefs,
  release: string,
  environment: string,
  system: Record<string, unknown> | null = null,
): Promise<boolean> {
  if (isTauri) {
    await invoke<boolean>('crash_reports_configure', { enabled: p.enabled, environment, system: p.system, log: p.log }).catch(() => false);
  }
  if (!SENTRY_DSN) return false;
  const want = p.enabled ? JSON.stringify([p.system, p.log, p.sessions]) : null;
  if (want === running) return running !== null;
  if (running !== null && sentry) {
    await sentry.close(2000);
    running = null;
  }
  if (want === null) return false;
  sentry ??= await import('@sentry/browser');
  const prefs = { ...p };
  sentry.init({
    dsn: SENTRY_DSN,
    release: `vpuppet@${release}`,
    environment,
    // No user, cookies, headers or bodies; the event's user and request go too (shapeEvent).
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [] },
    tracesSampleRate: 0,
    integrations: (defaults) => defaults.filter((i) => !dropIntegration(i.name, prefs)),
    beforeSend: (e) => shapeEvent(e, prefs, system),
    beforeBreadcrumb: (b) => (prefs.log ? scrubEvent(b) : null),
  });
  running = want;
  return true;
}
