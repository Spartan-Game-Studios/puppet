import { describe, expect, it } from 'vitest';
import { applyCrashReports, crashPrefs, crashReportsAvailable, DEFAULT_CRASH, dropIntegration, scrubEvent, shapeEvent, shouldAskAtStart, type CrashPrefs } from '../src/app/crash';
import type { Settings } from '../src/app/settings';

const prefs = (over: Partial<CrashPrefs> = {}): CrashPrefs => ({ ...DEFAULT_CRASH, enabled: true, ...over });

describe('crash report settings', () => {
  it('are off and unasked by default', () => {
    const s = {} as Settings;
    const p = crashPrefs(s);
    expect(p).toEqual({ enabled: false, system: true, log: true, sessions: true, asked: false });
    expect((s as { crash?: CrashPrefs }).crash).toBe(p); // persisted with the settings
  });

  it('keep an earlier yes from the old single checkbox, without asking again', () => {
    const s = { crashReports: true } as unknown as Settings;
    expect(crashPrefs(s)).toMatchObject({ enabled: true, asked: true });
    expect('crashReports' in s).toBe(false);
    const off = { crashReports: false } as unknown as Settings;
    expect(crashPrefs(off)).toMatchObject({ enabled: false, asked: false });
  });

  it('fill in fields missing from an older file', () => {
    const s = { crash: { enabled: true, asked: true } } as unknown as Settings;
    expect(crashPrefs(s)).toEqual({ enabled: true, system: true, log: true, sessions: true, asked: true });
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

describe('what a crash report holds', () => {
  const event = () => ({
    message: 'failed to read /Users/alice/x.vrm',
    user: { id: 'u1', ip_address: '203.0.113.9' } as unknown,
    request: { headers: { 'User-Agent': 'x' } } as unknown,
    server_name: 'alices-mac' as unknown,
    contexts: { culture: { timezone: 'Europe/Paris' }, os: { name: 'macOS' } } as Record<string, unknown> | undefined,
    breadcrumbs: [{ message: 'loaded /home/carol/m.vrm' }] as unknown[] | undefined,
    exception: { values: [{ value: 'C:\\Users\\Bob\\a', stacktrace: { frames: [{ filename: 'file:///home/carol/app.js', lineno: 3 }] } }] },
    level: 'error',
  });

  it('never has the user, IP, request or host name, and no user names in paths', () => {
    const out = shapeEvent(event(), prefs(), { gpu: 'Apple M2' });
    expect(out.user).toEqual({ ip_address: '0.0.0.0' });
    expect(out.request).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    expect(JSON.stringify(out)).not.toMatch(/alice|Bob|carol|203\.0\.113/);
    expect(out.exception.values[0].stacktrace.frames[0].lineno).toBe(3);
    expect(out.level).toBe('error');
  });

  it('has system details and the log only when allowed', () => {
    const all = shapeEvent(event(), prefs(), { gpu: 'Apple M2', os: 'macos' });
    expect(all.contexts).toMatchObject({ os: { name: 'macOS' }, vpuppet: { gpu: 'Apple M2' } });
    expect(all.breadcrumbs).toEqual([{ message: 'loaded ~/m.vrm' }]);
    const bare = shapeEvent(event(), prefs({ system: false, log: false }), { gpu: 'Apple M2' });
    expect(bare.contexts).toBeUndefined();
    expect(bare.breadcrumbs).toBeUndefined();
    expect(bare.message).toBe('failed to read ~/x.vrm');
  });

  it('never loads replay, tracing or feedback; sessions, locale and breadcrumbs follow the prefs', () => {
    for (const n of ['Replay', 'BrowserTracing', 'Feedback']) expect(dropIntegration(n, prefs())).toBe(true);
    for (const n of ['BrowserSession', 'CultureContext', 'Breadcrumbs', 'GlobalHandlers']) expect(dropIntegration(n, prefs())).toBe(false);
    const none = prefs({ system: false, log: false, sessions: false });
    expect(dropIntegration('BrowserSession', none)).toBe(true);
    expect(dropIntegration('CultureContext', none)).toBe(true);
    expect(dropIntegration('Breadcrumbs', none)).toBe(true);
    expect(dropIntegration('Console', none)).toBe(true);
    expect(dropIntegration('GlobalHandlers', none)).toBe(false); // the errors themselves
  });

  it('scrub every string', () => {
    expect(scrubEvent({ a: ['/home/x/y'], b: 2 })).toEqual({ a: ['~/y'], b: 2 });
  });
});
