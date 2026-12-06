import { describe, expect, it } from 'vitest';
import { buildReport, scrubPaths, type ReportInput } from '../src/app/help';

const base = (over: Partial<ReportInput> = {}): ReportInput => ({
  note: 'The camera never starts.',
  now: new Date('2026-12-05T12:00:00Z'),
  sys: {
    app_version: '0.1.0', os: 'linux', arch: 'x86_64', os_version: '6.8.0-45-generic', distro: 'Ubuntu 24.04.1 LTS',
    session: 'wayland', desktop: 'ubuntu:GNOME', appimage: true, steam: true, steam_runtime: true, demo_build: false,
  },
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15',
  language: 'en-US',
  screen: '1920x1080 @1x, window 1600x900',
  gpu: 'Mesa Intel(R) UHD Graphics 620',
  status: {
    screen: 'stage', renderFps: 60, library: 3, demoLocked: false, outputs: { vcam: false, vmc: false },
    model: { name: 'My Secret OC', id: 'ab'.repeat(32), author: 'me', vrm: '1.0', perfectSync: '52/52' },
  },
  tracking: { mode: 'face', state: 'NO SOURCE', source: 'none', where: 'worker', delegate: 'GPU', face: { fps: 0 } },
  devices: { cameras: 0, mics: 0 },
  log: [
    { t: '2026-12-05T11:59:58.000Z', text: 'OPENING CAMERA', err: false },
    { t: '2026-12-05T11:59:59.000Z', text: 'CAMERA ERROR: Invalid constraint', err: true },
    { t: '2026-12-05T11:59:59.500Z', text: 'loaded /home/alice/Models/x.vrm', err: false },
  ],
  ...over,
});

describe('bug report', () => {
  it('takes user names out of paths', () => {
    expect(scrubPaths('/Users/alice/Library/x and /home/bob/.config/y')).toBe('~/Library/x and ~/.config/y');
    expect(scrubPaths('C:\\Users\\Carol\\AppData\\x')).toBe('~\\AppData\\x');
    expect(scrubPaths('file:///Users/alice/a.vrm')).toBe('~/a.vrm');
    expect(scrubPaths('/usr/lib/x86_64-linux-gnu/gstreamer-1.0')).toBe('/usr/lib/x86_64-linux-gnu/gstreamer-1.0');
  });

  it('has what a Linux camera bug needs, and nothing personal', () => {
    const r = buildReport(base());
    expect(r).toContain('The camera never starts.');
    expect(r).toContain('version: 0.1.0');
    expect(r).toContain('distro: Ubuntu 24.04.1 LTS; session: wayland');
    expect(r).toContain('AppImage: yes; Steam runtime container: yes');
    expect(r).toContain('cameras seen: 0; microphones seen: 0');
    expect(r).toContain('GPU: Mesa Intel(R) UHD Graphics 620');
    expect(r).toContain('! CAMERA ERROR: Invalid constraint');
    expect(r).toContain('"perfectSync":"52/52"');
    expect(r).not.toContain('My Secret OC');
    expect(r).not.toContain('ab'.repeat(32));
    expect(r).not.toContain('alice');
    expect(r).toContain('loaded ~/Models/x.vrm');
  });

  it('works without the desktop app or a model', () => {
    const r = buildReport(base({ note: '  ', sys: null, status: null, tracking: null, devices: null, log: [] }));
    expect(r).toContain('(not filled in)');
    expect(r).toContain('unknown (browser build)');
    expect(r).toContain('- none');
    expect(r).toContain('(empty)');
    expect(r).not.toContain('distro');
  });
});
