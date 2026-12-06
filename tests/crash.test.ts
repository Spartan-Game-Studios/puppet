import { describe, expect, it } from 'vitest';
import { applyCrashReports, crashReportsAvailable, crashSetting, scrubEvent } from '../src/app/crash';
import type { Settings } from '../src/app/settings';

describe('crash reports', () => {
  it('are off unless the user turns them on', () => {
    const s = {} as Settings;
    const c = crashSetting(s);
    expect(c.get()).toBe(false);
    expect((s as { crashReports?: boolean }).crashReports).toBe(false); // persisted as an explicit off
    c.set(true);
    expect(crashSetting(s).get()).toBe(true);
  });

  it('do nothing in a build without a DSN, even when on', async () => {
    expect(crashReportsAvailable).toBe(false); // tests run without VITE_SENTRY_DSN
    expect(await applyCrashReports(true, '0.1.0', 'dev')).toBe(false);
  });

  it('take user names out of every string in an event', () => {
    const e = {
      message: 'failed to read /Users/alice/x.vrm',
      exception: { values: [{ value: 'C:\\Users\\Bob\\a', stacktrace: { frames: [{ filename: 'file:///home/carol/app.js', lineno: 3 }] } }] },
      breadcrumbs: [{ message: 'loaded /home/carol/m.vrm' }],
      level: 'error',
    };
    const out = scrubEvent(e);
    expect(JSON.stringify(out)).not.toMatch(/alice|Bob|carol/);
    expect(out.exception.values[0].stacktrace.frames[0].lineno).toBe(3);
    expect(out.level).toBe('error');
  });
});
