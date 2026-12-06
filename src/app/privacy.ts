/**
 * SETTINGS window, CRASH REPORTS section: what VPuppet may send to Sentry
 * (src/app/crash.ts), and the question asked at start-up until the user
 * answers it with "don't ask again".
 */
import { t } from '../i18n';
import type { CrashPrefs } from './crash';

export interface PrivacyDeps {
  /** Whether this build can send at all (has a DSN). */
  available: boolean;
  prefs: CrashPrefs;
  /** Save and apply after a change. */
  changed(): Promise<void>;
}

const SUB = ['system', 'log', 'sessions'] as const;

/** Fill the SETTINGS window's CRASH REPORTS block. `render()` re-reads the prefs. */
export function mountPrivacy(root: HTMLElement, deps: PrivacyDeps): { render(): void } {
  const row = (key: string, label: string, hint: string, sub = false) => `
    <label class="check privacy-row${sub ? ' sub' : ''}"><input type="checkbox" data-pref="${key}" />
      <span><b>${label}</b><small>${hint}</small></span></label>`;
  root.innerHTML = `
    <h2><span class="idx">01</span><span>${t('settings.crashTitle')}</span></h2>
    <p class="privacy-copy">${t('settings.crashIntro')}</p>
    ${row('enabled', t('settings.enabled'), t('settings.enabledHint'))}
    ${row('system', t('settings.system'), t('settings.systemHint'), true)}
    ${row('log', t('settings.log'), t('settings.logHint'), true)}
    ${row('sessions', t('settings.sessions'), t('settings.sessionsHint'), true)}
    <p class="privacy-copy mute privacy-never">${t('settings.never')}</p>
    <label class="check privacy-ask"><input type="checkbox" data-pref="ask" /><span>${t('settings.askAgain')}</span></label>
    <p class="privacy-copy mute privacy-unavailable" hidden>${t('settings.unavailable')}</p>`;
  const box = (k: string) => root.querySelector<HTMLInputElement>(`[data-pref="${k}"]`)!;

  function render(): void {
    const p = deps.prefs;
    box('enabled').checked = p.enabled;
    box('enabled').disabled = !deps.available;
    for (const k of SUB) {
      box(k).checked = p[k];
      box(k).disabled = !deps.available || !p.enabled;
    }
    box('ask').checked = !p.asked;
    box('ask').disabled = !deps.available;
    root.querySelector<HTMLElement>('.privacy-unavailable')!.hidden = deps.available;
  }

  root.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
    const k = el.dataset.pref;
    if (!k) return;
    if (k === 'ask') deps.prefs.asked = !el.checked;
    // Choosing here is an answer: don't ask again at start-up.
    else {
      (deps.prefs as unknown as Record<string, boolean>)[k] = el.checked;
      deps.prefs.asked = true;
    }
    render();
    void deps.changed();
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
