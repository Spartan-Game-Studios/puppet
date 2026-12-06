/**
 * SETTINGS window: DISPLAY, ACCESSIBILITY and LANGUAGE (PRIVACY is
 * src/app/privacy.ts). App-wide preferences, as opposed to the stage windows
 * (SCENE, FACE, ...), which set up the avatar.
 *
 * - UI scale: the webview's own zoom in the desktop app (pointer coordinates
 *   stay right), CSS zoom in a browser.
 * - Render quality: the 3D view's pixel ratio.
 * - Reduce motion: no UI animations or transitions, and no camera easing;
 *   SYSTEM follows the OS setting.
 * - High contrast: darker secondary text, stronger focus outlines, disabled
 *   controls more legible.
 * - Language: the same choice as HOME's LANG; switching reloads the window.
 */
import { t, locale, LOCALE_NAMES, LOCALES, setLocale, type Locale } from '../i18n';
import { isTauri } from './platform';

export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;
export type RenderQuality = 'sharp' | 'standard' | 'fast';
export type ReduceMotion = 'system' | 'on' | 'off';
export type Theme = 'system' | 'light' | 'dark';

/** VPuppet's own accent; the colour picker can set any other. */
export const DEFAULT_ACCENT = '#ff3b00';
/** Names the earlier swatches saved, read as their colour. */
const OLD_ACCENTS: Record<string, string> = { orange: '#ff3b00', yellow: '#ffd400', lime: '#8fe000', cyan: '#00c8f0', pink: '#ff4fd8' };

/** `#rrggbb` (lower case) from what a file or the hex field holds, or null. */
export function parseAccent(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (v in OLD_ACCENTS) return OLD_ACCENTS[v];
  let h = v.trim().toLowerCase().replace(/^#?/, '#');
  if (/^#[0-9a-f]{3}$/.test(h)) h = `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
  return /^#[0-9a-f]{6}$/.test(h) ? h : null;
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/** Text colour on the accent: black or white, whichever contrasts more. */
export function onAccent(hex: string): '#0a0a0a' | '#ffffff' {
  const l = luminance(hex);
  const vsBlack = (l + 0.05) / (luminance('#0a0a0a') + 0.05);
  const vsWhite = 1.05 / (l + 0.05);
  return vsBlack >= vsWhite ? '#0a0a0a' : '#ffffff';
}

export interface DisplayPrefs {
  theme: Theme;
  /** `#rrggbb`. */
  accent: string;
  uiScale: number;
  render: RenderQuality;
  fullscreen: boolean;
}
export interface A11yPrefs {
  reduceMotion: ReduceMotion;
  highContrast: boolean;
  /** Shortcut keys (<kbd>) on the top-bar buttons. */
  showKeys: boolean;
}

export const DEFAULT_DISPLAY: DisplayPrefs = { theme: 'light', accent: DEFAULT_ACCENT, uiScale: 1, render: 'sharp', fullscreen: false };
export const DEFAULT_A11Y: A11yPrefs = { reduceMotion: 'system', highContrast: false, showKeys: true };

/** Nearest offered scale (a hand-edited file may hold anything). */
export function clampScale(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 1;
  return UI_SCALES.reduce((a, b) => (Math.abs(b - n) < Math.abs(a - n) ? b : a), 1);
}

/** The 3D view's pixel ratio for a quality and the screen's devicePixelRatio. */
export function pixelRatioFor(q: RenderQuality, dpr: number): number {
  if (q === 'fast') return 0.75;
  if (q === 'standard') return 1;
  return Math.min(Math.max(dpr, 1), 2);
}

/** Dark theme on? */
export function themeDark(t: Theme, systemDark: boolean): boolean {
  return t === 'dark' || (t === 'system' && systemDark);
}

/** Reduce motion on? */
export function motionReduced(m: ReduceMotion, systemPrefers: boolean): boolean {
  return m === 'on' || (m === 'system' && systemPrefers);
}

const media = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
const systemReduce = () => media('(prefers-reduced-motion: reduce)');
const systemDark = () => media('(prefers-color-scheme: dark)');

export interface AppSettingsDeps {
  display: DisplayPrefs;
  a11y: A11yPrefs;
  /** Debug overlay (D): read and set through the stage's own toggle. */
  debug: { get(): boolean; set(on: boolean): void };
  setPixelRatio(r: number): void;
  setCameraEasing(on: boolean): void;
  persist(): void;
}

async function applyZoom(scale: number): Promise<void> {
  if (isTauri) {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    await getCurrentWebview().setZoom(scale).catch(() => {});
    document.documentElement.style.removeProperty('zoom');
    document.documentElement.style.removeProperty('--ui-zoom');
  } else {
    document.documentElement.style.setProperty('zoom', String(scale));
    document.documentElement.style.setProperty('--ui-zoom', String(scale));
  }
}

async function applyFullscreen(on: boolean, fromUser: boolean): Promise<void> {
  if (isTauri) {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setFullscreen(on).catch(() => {});
  } else if (fromUser) {
    // A browser only allows this from a click, so not at start-up.
    if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  }
}

/** Apply everything (at start-up and after each change). */
export function applyAppSettings(d: AppSettingsDeps, fromUser = false, what: 'all' | 'zoom' | 'fullscreen' | 'other' = 'all'): void {
  if (what === 'all' || what === 'zoom') void applyZoom(d.display.uiScale);
  if (what === 'all' || what === 'fullscreen') void applyFullscreen(d.display.fullscreen, fromUser);
  if (what === 'all' || what === 'other') {
    const root = document.documentElement;
    root.classList.toggle('theme-dark', themeDark(d.display.theme, systemDark()));
    root.style.setProperty('--accent', d.display.accent);
    root.style.setProperty('--on-accent', onAccent(d.display.accent));
    d.setPixelRatio(pixelRatioFor(d.display.render, window.devicePixelRatio || 1));
    const reduce = motionReduced(d.a11y.reduceMotion, systemReduce());
    document.body.classList.toggle('reduce-motion', reduce);
    d.setCameraEasing(!reduce);
    document.body.classList.toggle('high-contrast', d.a11y.highContrast);
    document.body.classList.toggle('no-keys', !d.a11y.showKeys);
  }
}

/** The prefs on `s`, filled in and cleaned (missing, older or hand-edited files). */
export function appPrefs(s: { display?: Partial<DisplayPrefs>; a11y?: Partial<A11yPrefs> }): { display: DisplayPrefs; a11y: A11yPrefs } {
  const d = (s.display = { ...DEFAULT_DISPLAY, ...(s.display ?? {}) });
  d.uiScale = clampScale(d.uiScale);
  if (!['system', 'light', 'dark'].includes(d.theme)) d.theme = 'light';
  d.accent = parseAccent(d.accent) ?? DEFAULT_ACCENT;
  if (!['sharp', 'standard', 'fast'].includes(d.render)) d.render = 'sharp';
  d.fullscreen = d.fullscreen === true;
  const a = (s.a11y = { ...DEFAULT_A11Y, ...(s.a11y ?? {}) });
  if (!['system', 'on', 'off'].includes(a.reduceMotion)) a.reduceMotion = 'system';
  a.highContrast = a.highContrast === true;
  a.showKeys = a.showKeys !== false;
  return { display: d as DisplayPrefs, a11y: a as A11yPrefs };
}

const seg = (name: string, opts: [string, string][]) =>
  `<div class="seg" role="radiogroup" data-seg="${name}">${opts.map(([v, l]) => `<button type="button" role="radio" data-value="${v}">${l}</button>`).join('')}</div>`;
const check = (name: string, label: string, hint?: string) =>
  `<label class="check set-check"><input type="checkbox" data-check="${name}" /><span><b>${label}</b>${hint ? `<small>${hint}</small>` : ''}</span></label>`;

/** Fill the DISPLAY, ACCESSIBILITY and LANGUAGE blocks. */
export function mountAppSettings(blocks: { display: HTMLElement; a11y: HTMLElement; language: HTMLElement }, d: AppSettingsDeps): { render(): void } {
  blocks.display.innerHTML = `
    <h2><span class="idx">01</span><span>${t('settings.display')}</span></h2>
    <div class="set-field"><span class="lbl">${t('settings.theme')}</span>
      ${seg('theme', [['system', t('settings.motionSystem')], ['light', t('settings.themeLight')], ['dark', t('settings.themeDark')]])}</div>
    <div class="set-field"><span class="lbl">${t('settings.accent')}</span>
      <div class="accent-pick">
        <input type="color" data-accent-color aria-label="${t('settings.accent')}" />
        <input type="text" data-accent-hex maxlength="7" spellcheck="false" autocomplete="off" aria-label="${t('settings.accentHex')}" />
        <span class="accent-sample" aria-hidden="true">${t('settings.accentSample')}</span>
        <button type="button" class="btn" data-accent-reset>${t('settings.accentReset')}</button>
      </div>
      <small class="set-hint">${t('settings.accentHint')}</small></div>
    <div class="set-field"><span class="lbl">${t('settings.uiScale')}</span>
      ${seg('uiScale', UI_SCALES.map((s) => [String(s), `${Math.round(s * 100)}%`]))}</div>
    <div class="set-field"><span class="lbl">${t('settings.render')}</span>
      ${seg('render', [['sharp', t('settings.renderSharp')], ['standard', t('settings.renderStandard')], ['fast', t('settings.renderFast')]])}
      <small class="set-hint">${t('settings.renderHint')}</small></div>
    ${check('fullscreen', t('settings.fullscreen'))}
    ${check('debug', t('settings.debug'), t('settings.debugHint'))}`;
  blocks.a11y.innerHTML = `
    <h2><span class="idx">02</span><span>${t('settings.a11y')}</span></h2>
    <div class="set-field"><span class="lbl">${t('settings.reduceMotion')}</span>
      ${seg('reduceMotion', [['system', t('settings.motionSystem')], ['on', t('settings.on')], ['off', t('settings.off')]])}
      <small class="set-hint">${t('settings.reduceMotionHint')}</small></div>
    ${check('highContrast', t('settings.highContrast'), t('settings.highContrastHint'))}
    ${check('showKeys', t('settings.showKeys'), t('settings.showKeysHint'))}`;
  blocks.language.innerHTML = `
    <h2><span class="idx">03</span><span>${t('settings.language')}</span></h2>
    <label class="row"><span class="lbl">${t('settings.languageLabel')}</span><select data-lang></select></label>
    <small class="set-hint">${t('settings.languageHint')}</small>`;
  const lang = blocks.language.querySelector<HTMLSelectElement>('[data-lang]')!;
  for (const l of LOCALES) lang.add(new Option(LOCALE_NAMES[l], l, false, l === locale));
  lang.addEventListener('change', () => setLocale(lang.value as Locale));

  const all = [blocks.display, blocks.a11y];
  const accentColor = blocks.display.querySelector<HTMLInputElement>('[data-accent-color]')!;
  const accentHex = blocks.display.querySelector<HTMLInputElement>('[data-accent-hex]')!;
  const setAccent = (hex: string) => {
    d.display.accent = hex;
    d.persist();
    applyAppSettings(d, true, 'other');
    render();
  };
  // The colour well: live while dragging (input), saved either way.
  accentColor.addEventListener('input', () => setAccent(parseAccent(accentColor.value) ?? DEFAULT_ACCENT));
  // The hex field: applies as soon as it holds a colour; red until it does.
  accentHex.addEventListener('input', () => {
    const hex = parseAccent(accentHex.value);
    accentHex.classList.toggle('bad', !hex);
    if (hex) setAccent(hex);
  });
  accentHex.addEventListener('blur', () => render());
  blocks.display.querySelector('[data-accent-reset]')!.addEventListener('click', () => {
    accentHex.value = DEFAULT_ACCENT;
    setAccent(DEFAULT_ACCENT);
  });
  const q = <E extends Element>(sel: string) => all.map((b) => b.querySelector<E>(sel)).find(Boolean)!;

  function render(): void {
    const segVal: Record<string, string> = { theme: d.display.theme, uiScale: String(d.display.uiScale), render: d.display.render, reduceMotion: d.a11y.reduceMotion };
    accentColor.value = d.display.accent;
    if (document.activeElement !== accentHex) accentHex.value = d.display.accent;
    accentHex.classList.remove('bad');
    for (const [name, v] of Object.entries(segVal)) {
      for (const b of q(`[data-seg="${name}"]`).querySelectorAll<HTMLButtonElement>('button')) {
        const on = b.dataset.value === v;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      }
    }
    q<HTMLInputElement>('[data-check="fullscreen"]').checked = d.display.fullscreen;
    q<HTMLInputElement>('[data-check="debug"]').checked = d.debug.get();
    q<HTMLInputElement>('[data-check="highContrast"]').checked = d.a11y.highContrast;
    q<HTMLInputElement>('[data-check="showKeys"]').checked = d.a11y.showKeys;
  }

  for (const b of all) {
    b.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-seg] button');
      if (!btn) return;
      const name = btn.parentElement!.dataset.seg!;
      const v = btn.dataset.value!;
      if (name === 'uiScale') d.display.uiScale = clampScale(Number(v));
      else if (name === 'render') d.display.render = v as RenderQuality;
      else if (name === 'reduceMotion') d.a11y.reduceMotion = v as ReduceMotion;
      else if (name === 'theme') d.display.theme = v as Theme;
      d.persist();
      applyAppSettings(d, true, name === 'uiScale' ? 'zoom' : 'other');
      render();
    });
    b.addEventListener('change', (e) => {
      const el = e.target as HTMLInputElement;
      const name = el.dataset.check;
      if (!name) return;
      if (name === 'debug') {
        d.debug.set(el.checked);
        render();
        return;
      }
      if (name === 'fullscreen') d.display.fullscreen = el.checked;
      else if (name === 'highContrast') d.a11y.highContrast = el.checked;
      else if (name === 'showKeys') d.a11y.showKeys = el.checked;
      d.persist();
      applyAppSettings(d, true, name === 'fullscreen' ? 'fullscreen' : 'other');
      render();
    });
  }
  // SYSTEM theme / reduce motion: follow the OS when it changes.
  for (const q of ['(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)']) {
    if (typeof matchMedia === 'function') matchMedia(q).addEventListener('change', () => applyAppSettings(d, false, 'other'));
  }
  // Fullscreen left by the window manager or Esc in a browser: keep the box honest.
  document.addEventListener('fullscreenchange', () => {
    if (isTauri) return;
    d.display.fullscreen = !!document.fullscreenElement;
    d.persist();
    render();
  });
  render();
  return { render };
}

/**
 * The SETTINGS sidebar: a vertical tab list; the chosen section shows on the
 * right. Up/Down (or Left/Right) move between sections, Home/End jump.
 */
export function mountSettingsNav(nav: HTMLElement): { show(paneId: string): void } {
  const tabs = [...nav.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  function show(paneId: string, focus = false): void {
    for (const tab of tabs) {
      const on = tab.dataset.pane === paneId;
      const pane = document.getElementById(tab.dataset.pane!);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      tab.classList.toggle('on', on);
      if (pane) {
        pane.hidden = !on;
        pane.setAttribute('aria-labelledby', tab.id);
      }
      if (on && focus) tab.focus();
    }
    const pane = document.getElementById(paneId);
    pane?.parentElement?.scrollTo({ top: 0 });
  }
  tabs.forEach((tab, i) => {
    tab.id ||= `settings-tab-${i}`;
    tab.setAttribute('aria-controls', tab.dataset.pane!);
    tab.addEventListener('click', () => show(tab.dataset.pane!));
  });
  nav.addEventListener('keydown', (e) => {
    const i = tabs.findIndex((tab) => tab === document.activeElement);
    if (i < 0) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : step ? (i + step + tabs.length) % tabs.length : -1;
    if (to < 0) return;
    e.preventDefault();
    show(tabs[to].dataset.pane!, true);
  });
  show(tabs[0].dataset.pane!);
  return { show: (id) => show(id) };
}
