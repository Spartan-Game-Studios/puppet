/**
 * SETTINGS window, DIAGNOSTIC DATA: whether VPuppet sends error reports to
 * Sentry (src/app/crash.ts) and what goes with them, as three presets (FULL
 * DATA, RESTRICTED, ANONYMIZED) or section by section and item by item
 * (system details, versions, logs, usage sessions); and the question asked at start-up until the user answers it
 * with "don't ask again".
 */
import { t, type Key } from '../i18n';
import { applyPreset, DIAG_SECTIONS, presetOf, type CrashPrefs, type DiagItem, type DiagPreset, type DiagSection } from './crash';

export interface PrivacyDeps {
  /** Whether this build can send at all (has a DSN). */
  available: boolean;
  prefs: CrashPrefs;
  /** Save and apply after a change. */
  changed(): Promise<void>;
}

const PRESETS: [DiagPreset, Key, Key][] = [
  ['full', 'settings.presetFull', 'settings.presetFullHint'],
  ['restricted', 'settings.presetRestricted', 'settings.presetRestrictedHint'],
  ['anonymized', 'settings.presetAnon', 'settings.presetAnonHint'],
];
/** Section switches, top to bottom, with their title and description. */
const SECTIONS: [DiagSection | 'sessions', Key, Key][] = [
  ['system', 'settings.system', 'settings.systemHint'],
  ['versions', 'settings.versions', 'settings.versionsHint'],
  ['log', 'settings.log', 'settings.logHint'],
  ['sessions', 'settings.sessions', 'settings.sessionsHint'],
];

/** An on/off switch (a checkbox with role="switch"). */
const toggle = (attr: string, label: string, cls = 'switch') => `<input type="checkbox" role="switch" class="${cls}" ${attr} aria-label="${label}" />`;

/** Fill the SETTINGS window's DIAGNOSTIC DATA pane. `render()` re-reads the prefs. */
export function mountPrivacy(root: HTMLElement, deps: PrivacyDeps): { render(): void } {
  const item = (i: DiagItem) => `
      <li><label class="diag-item">
        <span><b>${t(`settings.item_${i}` as Key)}</b><small>${t(`settings.item_${i}Hint` as Key)}</small></span>
        ${toggle(`data-item="${i}"`, t(`settings.item_${i}` as Key), 'switch small')}
      </label></li>`;
  const section = ([key, title, hint]: (typeof SECTIONS)[number]) => `
    <section class="diag-part" data-part="${key}">
      <div class="diag-head"><h3>${t(title)}</h3>${toggle(`data-pref="${key}"`, t(title))}</div>
      <p>${t(hint)}</p>
      ${key === 'sessions' ? '' : `<ul class="diag-items">${DIAG_SECTIONS[key].map(item).join('')}</ul>`}
    </section>`;
  root.innerHTML = `
    <h2><span class="idx">04</span><span>${t('settings.crashTitle')}</span></h2>
    <p class="privacy-copy">${t('settings.crashIntro')}</p>
    <div class="diag-master">
      <div><b>${t('settings.enabled')}</b><small>${t('settings.enabledHint')}</small></div>
      ${toggle('data-pref="enabled"', t('settings.enabled'))}
    </div>
    <div class="set-field diag-presets"><span class="lbl">${t('settings.preset')}</span>
      <div class="seg" role="radiogroup" aria-label="${t('settings.preset')}">
        ${PRESETS.map(([v, l]) => `<button type="button" role="radio" data-preset="${v}">${t(l)}</button>`).join('')}
      </div>
      <small class="set-hint diag-preset-hint" aria-live="polite"></small></div>
    ${SECTIONS.map(section).join('')}
    <p class="privacy-copy mute privacy-never">${t('settings.never')}</p>
    <label class="check privacy-ask"><input type="checkbox" data-pref="ask" /><span>${t('settings.askAgain')}</span></label>
    <p class="privacy-copy mute privacy-unavailable" hidden>${t('settings.unavailable')}</p>`;
  const box = (k: string) => root.querySelector<HTMLInputElement>(`[data-pref="${k}"]`)!;

  function render(): void {
    const p = deps.prefs;
    const live = deps.available && p.enabled;
    box('enabled').checked = p.enabled;
    box('enabled').disabled = !deps.available;
    for (const [key] of SECTIONS) {
      const on = p[key];
      box(key).checked = on;
      box(key).disabled = !live;
      root.querySelector(`[data-part="${key}"]`)!.classList.toggle('off', !live || !on);
      if (key === 'sessions') continue;
      for (const i of DIAG_SECTIONS[key]) {
        const el = root.querySelector<HTMLInputElement>(`[data-item="${i}"]`)!;
        el.checked = p.items[i];
        el.disabled = !live || !on;
      }
    }
    const preset = presetOf(p);
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-preset]')) {
      const on = b.dataset.preset === preset;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', String(on));
      b.disabled = !live;
    }
    const hint = PRESETS.find(([v]) => v === preset)?.[2] ?? 'settings.presetCustomHint';
    root.querySelector('.diag-preset-hint')!.textContent = t(hint);
    root.querySelector('.diag-presets')!.classList.toggle('off', !live);
    box('ask').checked = !p.asked;
    box('ask').disabled = !deps.available;
    root.querySelector<HTMLElement>('.privacy-unavailable')!.hidden = deps.available;
  }

  // Choosing anything here is an answer: don't ask again at start-up.
  const commit = () => {
    deps.prefs.asked = true;
    render();
    void deps.changed();
  };
  root.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.item) {
      deps.prefs.items[el.dataset.item as DiagItem] = el.checked;
      commit();
      return;
    }
    const k = el.dataset.pref;
    if (!k) return;
    if (k === 'ask') {
      deps.prefs.asked = !el.checked;
      render();
      void deps.changed();
      return;
    }
    (deps.prefs as unknown as Record<string, boolean>)[k] = el.checked;
    commit();
  });
  root.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-preset]');
    if (!b || b.disabled) return;
    applyPreset(deps.prefs, b.dataset.preset as DiagPreset);
    commit();
  });
  render();
  return { render };
}

let promptEl: HTMLDialogElement | null = null;

/** The start-up question is on screen (stage shortcuts wait). */
export function crashPromptOpen(): boolean {
  return !!promptEl?.open;
}

/**
 * Ask whether to send crash reports. Resolves when answered (or closed with
 * Esc, which leaves everything as it was and asks again next start).
 */
export function askCrashReports(deps: PrivacyDeps): Promise<void> {
  const d = document.createElement('dialog');
  d.className = 'crash-ask';
  d.setAttribute('aria-labelledby', 'crash-ask-title');
  d.innerHTML = `
    <h2 id="crash-ask-title"><span class="idx">!</span>${t('crashAsk.title')}</h2>
    <p>${t('crashAsk.body')}</p>
    <p class="mute">${t('settings.never')}</p>
    <label class="check crash-ask-remember"><input type="checkbox" /><span>${t('crashAsk.remember')}</span></label>
    <div class="row btns">
      <button type="button" class="btn accent crash-ask-yes">${t('crashAsk.yes')}</button>
      <button type="button" class="btn crash-ask-no">${t('crashAsk.no')}</button>
    </div>
    <p class="mute crash-ask-later">${t('crashAsk.later')}</p>`;
  document.body.append(d);
  promptEl = d;
  return new Promise((resolve) => {
    const done = async (send: boolean | null) => {
      if (send !== null) {
        deps.prefs.enabled = send;
        deps.prefs.asked = d.querySelector<HTMLInputElement>('.crash-ask-remember input')!.checked;
        await deps.changed();
      }
      d.close();
      d.remove();
      promptEl = null;
      resolve();
    };
    d.querySelector('.crash-ask-yes')!.addEventListener('click', () => void done(true));
    d.querySelector('.crash-ask-no')!.addEventListener('click', () => void done(false));
    d.addEventListener('cancel', (e) => {
      e.preventDefault();
      void done(null);
    });
    d.showModal();
    d.querySelector<HTMLElement>('.crash-ask-yes')!.focus();
  });
}
