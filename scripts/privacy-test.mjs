// DIAGNOSTIC DATA end to end in headless Chrome: the real app, the real
// start-up question and SETTINGS window, the real Sentry SDK. Sentry points at
// a made-up address (sentry.invalid) and every payload it tries to send is
// caught by request interception, so nothing leaves the machine.
//
//   node scripts/privacy-test.mjs
//
// For each choice it raises real errors (an uncaught throw, after a status
// message, a console warning, a click and a fetch) and checks exactly what
// would have been sent. Starts its own Vite (PUPPET_PORT, default 5243).
// PUPPET_CHROME_ARGS adds Chrome switches (CI: "--use-angle=swiftshader").
import { launch } from './lib/browser.mjs';
import { startVite } from './lib/vite.mjs';

const failures = [];
const check = (ok, msg, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!ok) {
    failures.push(msg);
    if (detail !== undefined) console.log('      ', JSON.stringify(detail).slice(0, 600));
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.env.VITE_SENTRY_DSN = 'http://testkey@sentry.invalid/1';
const vite = await startVite(Number(process.env.PUPPET_PORT ?? 5243));
const browser = await launch({ extraArgs: ['--use-fake-device-for-media-stream', ...(process.env.PUPPET_CHROME_ARGS ?? '').split(' ').filter(Boolean)] });

/** Parse a Sentry envelope: [{ type, payload }]. */
function parse(body) {
  const lines = body.split('\n').filter(Boolean);
  const items = [];
  for (let i = 1; i + 1 < lines.length; i += 2) {
    try {
      items.push({ type: JSON.parse(lines[i]).type, payload: JSON.parse(lines[i + 1]) });
    } catch {
      /* not JSON (attachments): not expected here */
    }
  }
  return items;
}

/** A fresh profile (no saved settings) with every Sentry request caught. */
async function open() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sent = [];
  let other = 0;
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('sentry.invalid')) {
      sent.push(...parse(route.request().postData() ?? ''));
      await route.fulfill({ status: 200, body: '{}' });
    } else if (/^https?:\/\/localhost[:/]/.test(url) || url.startsWith('data:') || url.startsWith('blob:')) await route.continue();
    else {
      other++; // anything else leaving the page would be a leak too
      await route.abort();
    }
  });
  const page = await context.newPage();
  await page.goto(vite.url);
  return { context, page, sent, others: () => other };
}

const settings = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('puppet.settings') ?? '{}').crash ?? null);
const promptShown = async (page) => page.locator('dialog.crash-ask[open]').isVisible().catch(() => false);
let n = 0;
/** Status message, console warning, a click and a fetch, then an uncaught error. Returns the event sent (or null). */
async function raise(page, sent) {
  const tag = `boom-${++n}`;
  const before = sent.length;
  await page.evaluate(async (tag) => {
    window.__puppet.setStatus(`TEST STATUS ${tag} /home/bob/x.vrm`);
    console.warn(`test warning ${tag}`);
    document.querySelector('.brand').click(); // a click breadcrumb, without opening or closing anything
    await fetch('/index.html').catch(() => {});
    setTimeout(() => {
      throw new Error(`${tag}: failed to read /Users/alice/Models/x.vrm`);
    }, 0);
  }, tag);
  for (let i = 0; i < 30; i++) {
    const ev = sent.slice(before).find((x) => x.type === 'event' && JSON.stringify(x.payload).includes(tag));
    if (ev) return ev.payload;
    await sleep(100);
  }
  return null;
}
const crumbs = (e) => (e?.breadcrumbs ?? []).map((b) => b.category);
const openDiag = async (page) => {
  if (!(await page.locator('#modal-settings[open]').count())) await page.click('#btn-settings');
  await page.click('#modal-settings [data-pane="privacy-block"]');
};

try {
  // ---- 1. First start: the question; "don't send" + remember.
  {
    const { context, page, sent, others } = await open();
    await page.waitForSelector('dialog.crash-ask[open]', { timeout: 15000 });
    check(true, 'first start asks about diagnostic data');
    await page.check('dialog.crash-ask .crash-ask-remember input');
    await page.click('dialog.crash-ask .crash-ask-no');
    await sleep(600);
    const s = await settings(page);
    check(s?.enabled === false && s?.asked === true, 'DON\'T SEND + remember is saved as off, answered', s);
    check((await raise(page, sent)) === null && sent.length === 0, 'nothing is sent after DON\'T SEND', sent);
    await page.reload();
    await sleep(3000);
    check(!(await promptShown(page)), 'remembered: not asked again after a reload');
    check(others() === 0, 'no request left the page for any other host');
    await context.close();
  }

  // ---- 2. SEND without remember: full data goes, and the question comes back.
  {
    const { context, page, sent } = await open();
    await page.waitForSelector('dialog.crash-ask[open]', { timeout: 15000 });
    await page.click('dialog.crash-ask .crash-ask-yes');
    await sleep(600);
    const s = await settings(page);
    check(s?.enabled === true && s?.asked === false, 'SEND without remember is saved as on, not answered', s);
    const e = await raise(page, sent);
    check(!!e, 'an uncaught error is sent with diagnostic data on');
    check(JSON.stringify(e?.user) === '{"ip_address":"0.0.0.0"}', 'user: only the 0.0.0.0 placeholder', e?.user);
    check(e && !('request' in e) && !('server_name' in e), 'no request (URL, headers) or host name', e && Object.keys(e));
    check(!JSON.stringify(sent).match(/alice|bob/), 'no user names anywhere in what was sent');
    check(e?.release === 'vpuppet@dev' && e?.environment === 'dev', 'full data: version and build type', [e?.release, e?.environment]);
    check(!!e?.contexts?.vpuppet?.gpu && !!e?.contexts?.vpuppet?.webview && !!e?.contexts?.culture, 'full data: graphics card, webview, language and time zone', e?.contexts);
    const c = crumbs(e);
    check(['status', 'console', 'ui.click', 'fetch'].every((k) => c.includes(k)), 'full data: status, console, click and network breadcrumbs', c);
    check(sent.some((x) => x.type === 'session'), 'full data: a usage session is sent');
    await page.reload();
    await page.waitForSelector('dialog.crash-ask[open]', { timeout: 15000 }).catch(() => {});
    check(await promptShown(page), 'not remembered: asked again after a reload');
    await page.check('dialog.crash-ask .crash-ask-remember input');
    await page.click('dialog.crash-ask .crash-ask-yes');
    await sleep(600);

    // ---- 3. SETTINGS → DIAGNOSTIC DATA: presets, items, sections, the switch.
    await openDiag(page);
    await page.click('#privacy-block [data-preset="anonymized"]');
    await sleep(600);
    let p = await settings(page);
    check(p.system === false && p.log === false && p.sessions === false && p.versions === true && p.items.app === true && p.items.build === false, 'ANONYMIZED is saved from the window', p);
    sent.length = 0;
    let a = await raise(page, sent);
    check(!!a && a.contexts === undefined && crumbs(a).length === 0, 'anonymized: no contexts and no breadcrumbs', a && { contexts: a.contexts, crumbs: crumbs(a) });
    check(a?.release === 'vpuppet@dev' && a?.environment === undefined, 'anonymized: version only, no build type', [a?.release, a?.environment]);
    check(!sent.some((x) => x.type === 'session'), 'anonymized: no usage session', sent.map((x) => x.type));

    await page.click('#privacy-block [data-preset="restricted"]');
    await sleep(400);
    sent.length = 0;
    a = await raise(page, sent);
    check(!!a?.contexts?.vpuppet?.gpu && !a?.contexts?.culture && crumbs(a).length === 0, 'restricted: graphics card, no language, no breadcrumbs', a?.contexts);

    await page.click('#privacy-block [data-preset="full"]');
    await page.uncheck('#privacy-block [data-item="gpu"]');
    await page.uncheck('#privacy-block [data-item="console"]');
    await sleep(600);
    p = await settings(page);
    check(p.items.gpu === false && p.items.console === false, 'single item switches are saved', p.items);
    sent.length = 0;
    a = await raise(page, sent);
    check(!!a?.contexts?.vpuppet && !('gpu' in a.contexts.vpuppet) && !!a.contexts.vpuppet.webview, 'graphics card off: not sent, the rest is', a?.contexts?.vpuppet);
    check(!crumbs(a).includes('console') && crumbs(a).includes('status'), 'console off: no console breadcrumbs, status ones still', crumbs(a));

    await page.uncheck('#privacy-block [data-pref="log"]');
    await sleep(400);
    sent.length = 0;
    a = await raise(page, sent);
    check(!!a && crumbs(a).length === 0, 'LOGS section off: no breadcrumbs, whatever its items say', crumbs(a));

    await page.uncheck('#privacy-block [data-pref="enabled"]');
    await sleep(600);
    p = await settings(page);
    check(p.enabled === false, 'the main switch is saved off', p);
    sent.length = 0;
    a = await raise(page, sent);
    check(a === null && sent.length === 0, 'main switch off: nothing at all is sent', sent.map((x) => x.type));
    await context.close();
  }
} catch (e) {
  failures.push(String(e));
  console.log('FAIL ', e);
} finally {
  await browser.close();
  vite.close();
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nall passed');
process.exit(failures.length ? 1 : 0);
