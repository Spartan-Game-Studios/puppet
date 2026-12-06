/**
 * Diagnostic data (Sentry) for the webview: uncaught errors and unhandled
 * rejections. The native side is src-tauri/src/crash.rs; the controls are in
 * SETTINGS → DIAGNOSTIC DATA (src/app/privacy.ts), and the first start asks.
 *
 * - Only in builds made with VITE_SENTRY_DSN (CI secret). Without it, or with
 *   diagnostic data off, @sentry/browser is never even loaded.
 * - What goes with an error is the user's choice (CrashPrefs): four sections
 *   (system details, versions, logs, usage sessions), each with its own items.
 * - Never: models, images, camera frames, IP address (a 0.0.0.0 placeholder
 *   stops Sentry deriving a location), cookies, headers, session replay or
 *   performance tracing; file paths lose the user's name before sending.
 */
import type { BrowserOptions } from '@sentry/browser';
import type { Settings } from './settings';
import { invoke, isTauri } from './platform';
import { scrubPaths } from './help';

export const SENTRY_DSN: string | undefined = (import.meta.env.VITE_SENTRY_DSN as string | undefined) || undefined;

/** Whether this build can send diagnostic data at all. */
export const crashReportsAvailable = !!SENTRY_DSN;

/** The sections and the items in each (usage sessions is one thing, no items). */
export const DIAG_SECTIONS = {
  system: ['os', 'cpu', 'gpu', 'locale', 'desktop'],
  versions: ['app', 'build', 'engine'],
  log: ['status', 'console', 'ui', 'network'],
} as const;
export type DiagSection = keyof typeof DIAG_SECTIONS;
export type DiagItem = (typeof DIAG_SECTIONS)[DiagSection][number];
export const DIAG_ITEMS = Object.values(DIAG_SECTIONS).flat() as DiagItem[];

/** What the user lets VPuppet send (settings.crash). */
export interface CrashPrefs {
  /** Send diagnostic data at all: every report holds the error and where it happened. */
  enabled: boolean;
  /** Section switches. */
  system: boolean;
  versions: boolean;
  log: boolean;
  /** One anonymous "started / crashed" ping per launch, for crash-free stats. */
  sessions: boolean;
  /** Item switches, inside their section's. */
  items: Record<DiagItem, boolean>;
  /** The start-up question was answered with "don't ask again". */
  asked: boolean;
}

const allItems = (v: boolean) => Object.fromEntries(DIAG_ITEMS.map((i) => [i, v])) as Record<DiagItem, boolean>;

export const DEFAULT_CRASH: CrashPrefs = { enabled: false, system: true, versions: true, log: true, sessions: true, items: allItems(true), asked: false };

type Holder = Settings & { crash?: Partial<CrashPrefs>; crashReports?: boolean };

/**
 * The prefs, filled in on `s` if missing. A file from before SETTINGS had a
 * single `crashReports` box: on means the user already chose, so don't ask.
 */
export function crashPrefs(s: Settings): CrashPrefs {
  const h = s as Holder;
  if (!h.crash || typeof h.crash !== 'object') {
    const legacy = h.crashReports === true;
    h.crash = { ...DEFAULT_CRASH, items: allItems(true), enabled: legacy, asked: legacy };
  }
  const c = h.crash;
  for (const k of ['enabled', 'system', 'versions', 'log', 'sessions', 'asked'] as const) {
    if (typeof c[k] !== 'boolean') c[k] = DEFAULT_CRASH[k];
  }
  const items = (c.items && typeof c.items === 'object' ? c.items : {}) as Partial<Record<DiagItem, boolean>>;
  for (const i of DIAG_ITEMS) if (typeof items[i] !== 'boolean') items[i] = true;
  c.items = items as Record<DiagItem, boolean>;
  delete h.crashReports;
  return c as CrashPrefs;
}

/** What is actually sent: each item counts only with its section on. */
export type Included = Record<DiagItem | 'sessions', boolean>;
export function included(p: CrashPrefs): Included {
  const out = { sessions: p.sessions } as Included;
  for (const [sec, items] of Object.entries(DIAG_SECTIONS) as [DiagSection, readonly DiagItem[]][]) {
    for (const i of items) out[i] = p[sec] && p.items[i];
  }
  return out;
}

export type DiagPreset = 'full' | 'restricted' | 'anonymized';

/** What each preset sends with an error. */
export const DIAG_PRESETS: Record<DiagPreset, Included> = {
  full: { ...allItems(true), sessions: true },
  restricted: { ...allItems(false), os: true, cpu: true, gpu: true, app: true, build: true, engine: true, sessions: false },
  anonymized: { ...allItems(false), app: true, sessions: false },
};

/** The preset the prefs match, or 'custom'. */
export function presetOf(p: CrashPrefs): DiagPreset | 'custom' {
  const now = included(p);
  for (const [name, q] of Object.entries(DIAG_PRESETS) as [DiagPreset, Included][]) {
    if ((Object.keys(q) as (keyof Included)[]).every((k) => q[k] === now[k])) return name;
  }
  return 'custom';
}

/**
 * Set sections and items from a preset (leaves `enabled` and `asked`). A
 * section the preset doesn't use is switched off with its items left as they
 * were, so switching it back on brings back the user's own choice.
 */
export function applyPreset(p: CrashPrefs, name: DiagPreset): void {
  const q = DIAG_PRESETS[name];
  for (const [sec, items] of Object.entries(DIAG_SECTIONS) as [DiagSection, readonly DiagItem[]][]) {
    p[sec] = items.some((i) => q[i]);
    if (p[sec]) for (const i of items) p.items[i] = q[i];
  }
  p.sessions = q.sessions;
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

/** The app's own facts about the system (sent as the `vpuppet` context), by item. */
export const FACT_ITEMS: Record<string, DiagItem> = {
  os: 'os',
  os_version: 'os',
  distro: 'os',
  arch: 'cpu',
  gpu: 'gpu',
  session: 'desktop',
  desktop: 'desktop',
  appimage: 'desktop',
  steam: 'desktop',
  steam_runtime: 'desktop',
  webview: 'engine',
};

/** Which log item a breadcrumb belongs to (null: never sent). */
export function breadcrumbItem(category: string | undefined): DiagItem | null {
  if (category === 'status') return 'status';
  if (category === 'console') return 'console';
  if (category === 'navigation' || category?.startsWith('ui.')) return 'ui';
  if (category === 'fetch' || category === 'xhr') return 'network';
  return null;
}

type Crumb = { category?: string };
type SentryEvent = {
  user?: unknown;
  request?: unknown;
  server_name?: unknown;
  release?: string;
  environment?: string;
  contexts?: Record<string, unknown>;
  breadcrumbs?: Crumb[];
};

/**
 * What leaves with an event: no user, request or host name ever; contexts,
 * versions and breadcrumbs only as far as the user allows; every string scrubbed.
 */
export function shapeEvent<E extends SentryEvent>(e: E, inc: Included, facts: Record<string, unknown> | null): E {
  // A placeholder IP: without one Sentry looks up the sender's IP and keeps
  // the city, even with IP storage off. 0.0.0.0 resolves to nowhere.
  e.user = { ip_address: '0.0.0.0' };
  delete e.request;
  delete e.server_name;
  if (!inc.app) delete e.release;
  if (!inc.build) delete e.environment;
  const contexts: Record<string, unknown> = {};
  if (inc.locale && e.contexts?.culture) contexts.culture = e.contexts.culture;
  const mine = Object.fromEntries(Object.entries(facts ?? {}).filter(([k]) => FACT_ITEMS[k] && inc[FACT_ITEMS[k]]));
  if (Object.keys(mine).length) contexts.vpuppet = mine;
  if (Object.keys(contexts).length) e.contexts = contexts;
  else delete e.contexts;
  const crumbs = (e.breadcrumbs ?? []).filter((b) => {
    const item = breadcrumbItem(b.category);
    return item !== null && inc[item];
  });
  if (crumbs.length) e.breadcrumbs = crumbs;
  else delete e.breadcrumbs;
  return scrubEvent(e);
}

/** Integrations to drop: never replay, tracing, feedback or request data; the rest by the items. */
export function dropIntegration(name: string, inc: Included): boolean {
  if (/Replay|BrowserTracing|Feedback|HttpContext/i.test(name)) return true;
  if (!inc.sessions && name === 'BrowserSession') return true;
  if (!inc.locale && name === 'CultureContext') return true;
  if (!inc.console && name === 'Console') return true;
  if (!inc.ui && !inc.network && name === 'Breadcrumbs') return true;
  return false;
}

/** What Rust may send (src-tauri/src/crash.rs `Include`). */
export function nativeInclude(inc: Included) {
  return { os: inc.os, device: inc.cpu, runtime: inc.engine, log: inc.status, release: inc.app, environment: inc.build };
}

let sentry: typeof import('@sentry/browser') | null = null;
/** The choice the running client was started with (null: not running). */
let running: string | null = null;
let current: Included | null = null;

/** A VPuppet status message, as a breadcrumb (STATUS MESSAGES). */
export function noteStatus(message: string, err = false): void {
  if (!sentry || !current?.status) return;
  sentry.addBreadcrumb({ category: 'status', message, level: err ? 'error' : 'info' });
}

/**
 * Apply the prefs: start, restart (choice changed) or stop diagnostic data in
 * the webview and in Rust. `environment` is e.g. "full" / "demo" / "dev";
 * `facts` is the app's system summary, sent item by item as allowed.
 */
export async function applyCrashReports(
  p: CrashPrefs,
  release: string,
  environment: string,
  facts: Record<string, unknown> | null = null,
  /** Tests only: where payloads go instead of Sentry (tests/crashSentry.test.ts). */
  test?: Pick<BrowserOptions, 'transport'>,
): Promise<boolean> {
  const inc = included(p);
  if (isTauri) {
    await invoke<boolean>('crash_reports_configure', { enabled: p.enabled, environment, include: nativeInclude(inc) }).catch(() => false);
  }
  if (!SENTRY_DSN) return false;
  const want = p.enabled ? JSON.stringify(inc) : null;
  if (want === running) return running !== null;
  if (running !== null && sentry) {
    // Drop the running usage session first: it lives on the scope, not the
    // client, so a restarted client would go on reporting it (with every
    // error) even with USAGE SESSIONS now off.
    sentry.getIsolationScope().setSession();
    sentry.getCurrentScope().setSession();
    await sentry.close(2000);
    running = null;
    current = null;
  }
  if (want === null) return false;
  sentry ??= await import('@sentry/browser');
  sentry.init({
    dsn: SENTRY_DSN,
    release: inc.app ? `vpuppet@${release}` : undefined,
    environment: inc.build ? environment : undefined,
    // No user, cookies, headers or bodies; the event's user and request go too (shapeEvent).
    dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [] },
    tracesSampleRate: 0,
    integrations: (defaults) => defaults.filter((i) => !dropIntegration(i.name, inc)),
    beforeSend: (e) => shapeEvent(e, inc, facts),
    beforeBreadcrumb: (b) => {
      const item = breadcrumbItem(b.category);
      return item && inc[item] ? scrubEvent(b) : null;
    },
    ...test,
  });
  running = want;
  current = inc;
  return true;
}
