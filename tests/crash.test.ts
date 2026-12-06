import { describe, expect, it } from 'vitest';
import {
  applyCrashReports,
  applyPreset,
  breadcrumbItem,
  crashPrefs,
  crashReportsAvailable,
  DEFAULT_CRASH,
  DIAG_ITEMS,
  dropIntegration,
  included,
  nativeInclude,
  presetOf,
  scrubEvent,
  shapeEvent,
  shouldAskAtStart,
  type CrashPrefs,
  type Included,
} from '../src/app/crash';
import type { Settings } from '../src/app/settings';

const prefs = (over: Partial<CrashPrefs> = {}): CrashPrefs => ({ ...DEFAULT_CRASH, items: { ...DEFAULT_CRASH.items }, enabled: true, ...over });
const all = (v: boolean): Included => ({ ...(Object.fromEntries(DIAG_ITEMS.map((i) => [i, v])) as Record<string, boolean>), sessions: v }) as Included;

describe('diagnostic data settings', () => {
  it('are off and unasked by default, with every part ready', () => {
    const s = {} as Settings;
    const p = crashPrefs(s);
    expect(p).toMatchObject({ enabled: false, system: true, versions: true, log: true, sessions: true, asked: false });
    expect(Object.values(p.items).every(Boolean)).toBe(true);
    expect((s as { crash?: CrashPrefs }).crash).toBe(p); // persisted with the settings
  });

  it('keep an earlier yes from the old single checkbox, without asking again', () => {
    const s = { crashReports: true } as unknown as Settings;
    expect(crashPrefs(s)).toMatchObject({ enabled: true, asked: true });
    expect('crashReports' in s).toBe(false);
    expect(crashPrefs({ crashReports: false } as unknown as Settings)).toMatchObject({ enabled: false, asked: false });
  });

  it('fill in sections and items missing from an older file', () => {
    const s = { crash: { enabled: true, asked: true, log: false, items: { gpu: false } } } as unknown as Settings;
    const p = crashPrefs(s);
    expect(p).toMatchObject({ enabled: true, asked: true, log: false, versions: true });
    expect(p.items.gpu).toBe(false);
    expect(p.items.os).toBe(true);
  });

  it('count an item only with its section on', () => {
    const p = prefs({ log: false });
    p.items.gpu = false;
    const inc = included(p);
    expect(inc.gpu).toBe(false);
    expect(inc.os).toBe(true);
    expect(inc.status).toBe(false); // section off
  });

  it('ask at start-up only in a build that can send, until "don\'t ask again"', () => {
    expect(shouldAskAtStart(prefs({ asked: false }), true)).toBe(true);
    expect(shouldAskAtStart(prefs({ asked: true }), true)).toBe(false);
    expect(shouldAskAtStart(prefs({ asked: false }), false)).toBe(false);
  });

  it('do nothing in a build without a DSN, even when on', async () => {
    expect(crashReportsAvailable).toBe(false); // tests run without VITE_SENTRY_DSN
    expect(await applyCrashReports(prefs(), '0.1.0', 'dev')).toBe(false);
  });
});

describe('presets', () => {
  it('recognise the three, and custom', () => {
    const p = prefs();
    expect(presetOf(p)).toBe('full');
    applyPreset(p, 'restricted');
    expect(presetOf(p)).toBe('restricted');
    expect(included(p)).toMatchObject({ os: true, cpu: true, gpu: true, locale: false, desktop: false, app: true, status: false, sessions: false });
    applyPreset(p, 'anonymized');
    expect(presetOf(p)).toBe('anonymized');
    expect(Object.entries(included(p)).filter(([, v]) => v).map(([k]) => k)).toEqual(['app']);
    p.items.build = true;
    expect(presetOf(p)).toBe('custom');
  });

  it('keep the switch, the start-up answer and the items of sections they turn off', () => {
    const p = prefs({ enabled: false, asked: true });
    p.items.console = false;
    applyPreset(p, 'anonymized');
    expect(p).toMatchObject({ enabled: false, asked: true, system: false, log: false, sessions: false, versions: true });
    expect(p.items.console).toBe(false); // left as the user had it
    applyPreset(p, 'full');
    expect(p.items.console).toBe(true);
  });
});

describe('what a report holds', () => {
  const event = () => ({
    message: 'failed to read /Users/alice/x.vrm',
    user: { id: 'u1', ip_address: '203.0.113.9' } as unknown,
    request: { headers: { 'User-Agent': 'x' } } as unknown,
    server_name: 'alices-mac' as unknown,
    release: 'vpuppet@0.1.0' as string | undefined,
    environment: 'full' as string | undefined,
    contexts: { culture: { timezone: 'Europe/Paris' }, browser: { name: 'x' } } as Record<string, unknown> | undefined,
    breadcrumbs: [
      { category: 'status', message: 'loaded /home/carol/m.vrm' },
      { category: 'console', message: 'warn' },
      { category: 'ui.click', message: 'button#x' },
      { category: 'fetch', message: 'GET /a' },
      { category: 'sentry.event', message: '?' },
    ] as { category?: string; message?: string }[] | undefined,
    exception: { values: [{ value: 'C:\\Users\\Bob\\a', stacktrace: { frames: [{ filename: 'file:///home/carol/app.js', lineno: 3 }] } }] },
  });
  const facts = { os: 'linux', os_version: '6.8', distro: 'Ubuntu', arch: 'x86_64', gpu: 'Mesa', session: 'wayland', webview: 'WebKit', secret: 'no' };

  it('never has the user, IP, request or host name, and no user names in paths', () => {
    const out = shapeEvent(event(), all(true), facts);
    expect(out.user).toEqual({ ip_address: '0.0.0.0' });
    expect(out.request).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/alice|Bob|carol|203\.0\.113/);
    expect(out.exception.values[0].stacktrace.frames[0].lineno).toBe(3);
  });

  it('has everything allowed with every item on, and nothing unknown', () => {
    const out = shapeEvent(event(), all(true), facts);
    expect(out.contexts).toEqual({ culture: { timezone: 'Europe/Paris' }, vpuppet: { os: 'linux', os_version: '6.8', distro: 'Ubuntu', arch: 'x86_64', gpu: 'Mesa', session: 'wayland', webview: 'WebKit' } });
    expect(out.breadcrumbs!.map((b) => b.category)).toEqual(['status', 'console', 'ui.click', 'fetch']);
    expect(out.release).toBe('vpuppet@0.1.0');
  });

  it('drops each item that is off', () => {
    const inc = { ...all(true), gpu: false, locale: false, desktop: false, console: false, network: false, build: false };
    const out = shapeEvent(event(), inc, facts);
    expect(out.contexts).toEqual({ vpuppet: { os: 'linux', os_version: '6.8', distro: 'Ubuntu', arch: 'x86_64', webview: 'WebKit' } });
    expect(out.breadcrumbs!.map((b) => b.category)).toEqual(['status', 'ui.click']);
    expect(out.environment).toBeUndefined();
    expect(out.release).toBe('vpuppet@0.1.0');
  });

  it('with everything off, holds only the error', () => {
    const out = shapeEvent(event(), all(false), facts);
    expect(out.contexts).toBeUndefined();
    expect(out.breadcrumbs).toBeUndefined();
    expect(out.release).toBeUndefined();
    expect(out.message).toBe('failed to read ~/x.vrm');
  });

  it('sorts breadcrumbs into log items', () => {
    expect(breadcrumbItem('status')).toBe('status');
    expect(breadcrumbItem('navigation')).toBe('ui');
    expect(breadcrumbItem('xhr')).toBe('network');
    expect(breadcrumbItem('sentry.transaction')).toBeNull();
    expect(breadcrumbItem(undefined)).toBeNull();
  });

  it('loads only the integrations the items need', () => {
    for (const n of ['Replay', 'BrowserTracing', 'Feedback', 'HttpContext']) expect(dropIntegration(n, all(true))).toBe(true);
    for (const n of ['BrowserSession', 'CultureContext', 'Breadcrumbs', 'Console', 'GlobalHandlers']) expect(dropIntegration(n, all(true))).toBe(false);
    const none = all(false);
    for (const n of ['BrowserSession', 'CultureContext', 'Breadcrumbs', 'Console']) expect(dropIntegration(n, none)).toBe(true);
    expect(dropIntegration('GlobalHandlers', none)).toBe(false); // the errors themselves
    expect(dropIntegration('Breadcrumbs', { ...none, network: true })).toBe(false);
  });

  it('tell Rust the same choice', () => {
    expect(nativeInclude({ ...all(false), os: true, engine: true, app: true })).toEqual({ os: true, device: false, runtime: true, log: false, release: true, environment: false });
  });

  it('scrub every string', () => {
    expect(scrubEvent({ a: ['/home/x/y'], b: 2 })).toEqual({ a: ['~/y'], b: 2 });
  });
});
