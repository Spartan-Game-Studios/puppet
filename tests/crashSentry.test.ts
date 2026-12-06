/**
 * DIAGNOSTIC DATA end to end in the webview's own SDK: the real
 * @sentry/browser, started by applyCrashReports exactly as the app does, with a
 * test transport that records every payload instead of sending it. Each test
 * raises an error and adds one breadcrumb of every log kind, then reads what
 * would have left the machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrashPrefs } from '../src/app/crash';

type Item = { type: string; payload: Record<string, any> };
const FACTS = { os: 'linux', os_version: '6.8', distro: 'Ubuntu 24.04', arch: 'x86_64', gpu: 'Mesa Intel', session: 'wayland', desktop: 'GNOME', appimage: true, steam: true, steam_runtime: false, webview: 'WebKitGTK/2.44' };

let sent: Item[][] = [];

function parse(body: string | Uint8Array): Item[] {
  const lines = (typeof body === 'string' ? body : new TextDecoder().decode(body)).split('\n').filter(Boolean);
  const items: Item[] = [];
  for (let i = 1; i + 1 < lines.length; i += 2) items.push({ type: JSON.parse(lines[i]).type, payload: JSON.parse(lines[i + 1]) });
  return items;
}

async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_SENTRY_DSN', 'http://testkey@sentry.invalid/1');
  const crash = await import('../src/app/crash');
  const S = await import('@sentry/browser');
  const transport = (o: Parameters<typeof S.createTransport>[0]) =>
    S.createTransport(o, async (req) => {
      sent.push(parse(req.body));
      return { statusCode: 200 };
    });
  const prefs = (setup: (p: CrashPrefs) => void = () => {}) => {
    const p = crash.crashPrefs({} as never);
    p.enabled = true;
    p.asked = true;
    setup(p);
    return p;
  };
  const start = (p: CrashPrefs) => crash.applyCrashReports(p, '0.1.0', 'full', FACTS, { transport });
  /** An error after one breadcrumb of every log kind; returns the event that went out (or null). */
  const report = async () => {
    crash.noteStatus('OPENING CAMERA /home/bob/cam');
    console.warn('a console warning');
    S.addBreadcrumb({ category: 'ui.click', message: 'button#btn-open' });
    S.addBreadcrumb({ category: 'fetch', message: 'GET /models/x.vrm' });
    S.captureException(new Error('failed to read /Users/alice/Models/x.vrm'));
    await S.flush(2000);
    return sent.flat().find((i) => i.type === 'event')?.payload ?? null;
  };
  const integration = (name: string) => !!S.getClient()?.getIntegrationByName(name);
  return { crash, S, prefs, start, report, integration };
}

beforeEach(() => {
  sent = [];
  delete (globalThis as { __SENTRY__?: unknown }).__SENTRY__;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  const S = await import('@sentry/browser');
  await S.close(500);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('diagnostic data, through the real Sentry SDK', () => {
  it('sends nothing at all while switched off', async () => {
    const { prefs, start, report } = await load();
    expect(await start(prefs((p) => (p.enabled = false)))).toBe(false);
    expect(await report()).toBeNull();
    expect(sent).toEqual([]);
  });

  it('FULL DATA: everything allowed, and never the user, IP, request or user names', async () => {
    const { crash, prefs, start, report, integration } = await load();
    const p = prefs((q) => crash.applyPreset(q, 'full'));
    expect(await start(p)).toBe(true);
    const e = await report();
    expect(e).not.toBeNull();
    expect(e!.release).toBe('vpuppet@0.1.0');
    expect(e!.environment).toBe('full');
    expect(e!.contexts.vpuppet).toEqual(FACTS);
    expect(e!.breadcrumbs.map((b: { category: string }) => b.category).sort()).toEqual(['console', 'fetch', 'status', 'ui.click']);
    expect(e!.user).toEqual({ ip_address: '0.0.0.0' });
    expect(e!.request).toBeUndefined();
    expect(e!.server_name).toBeUndefined();
    expect(JSON.stringify(sent)).not.toMatch(/alice|bob/);
    expect(integration('BrowserSession')).toBe(true);
  });

  it('ANONYMIZED: the error and VPuppet\'s version, nothing else', async () => {
    const { crash, prefs, start, report, integration } = await load();
    await start(prefs((q) => crash.applyPreset(q, 'anonymized')));
    const e = await report();
    expect(e!.exception.values[0].value).toBe('failed to read ~/Models/x.vrm');
    expect(e!.release).toBe('vpuppet@0.1.0');
    expect(e!.environment).toBeUndefined();
    expect(e!.contexts).toBeUndefined();
    expect(e!.breadcrumbs).toBeUndefined();
    expect(integration('BrowserSession')).toBe(false);
    expect(integration('CultureContext')).toBe(false);
    expect(integration('Console')).toBe(false);
    expect(integration('Breadcrumbs')).toBe(false);
  });

  it('RESTRICTED: operating system, CPU, graphics card and versions only', async () => {
    const { crash, prefs, start, report, integration } = await load();
    await start(prefs((q) => crash.applyPreset(q, 'restricted')));
    const e = await report();
    expect(e!.contexts).toEqual({ vpuppet: { os: 'linux', os_version: '6.8', distro: 'Ubuntu 24.04', arch: 'x86_64', gpu: 'Mesa Intel', webview: 'WebKitGTK/2.44' } });
    expect(e!.environment).toBe('full');
    expect(e!.breadcrumbs).toBeUndefined();
    expect(integration('BrowserSession')).toBe(false);
  });

  it('single items: graphics card, language, console and network off', async () => {
    const { prefs, start, report, integration } = await load();
    await start(
      prefs((q) => {
        q.items.gpu = false;
        q.items.locale = false;
        q.items.console = false;
        q.items.network = false;
      }),
    );
    const e = await report();
    expect(e!.contexts.vpuppet.gpu).toBeUndefined();
    expect(e!.contexts.vpuppet.os).toBe('linux');
    expect(e!.contexts.culture).toBeUndefined();
    expect(e!.breadcrumbs.map((b: { category: string }) => b.category).sort()).toEqual(['status', 'ui.click']);
    expect(integration('CultureContext')).toBe(false);
    expect(integration('Console')).toBe(false);
  });

  it('a section switched off overrides its items', async () => {
    const { prefs, start, report } = await load();
    await start(
      prefs((q) => {
        q.log = false;
        q.system = false;
      }),
    );
    const e = await report();
    expect(Object.values(e!.contexts ?? {}).length).toBe(1); // only versions: the webview, under vpuppet
    expect(e!.contexts.vpuppet).toEqual({ webview: 'WebKitGTK/2.44' });
    expect(e!.breadcrumbs).toBeUndefined();
  });

  it('switching off stops sending, and a change restarts with the new choice', async () => {
    const { crash, prefs, start, report, S } = await load();
    const p = prefs();
    await start(p);
    p.items.app = false;
    await start(p);
    const e = await report();
    expect(e!.release).toBeUndefined();
    sent = [];
    p.enabled = false;
    expect(await start(p)).toBe(false);
    S.captureException(new Error('after switching off'));
    crash.noteStatus('ignored');
    await S.flush(500);
    expect(sent).toEqual([]);
  });
});
