/**
 * HELP window (F1): the VPuppet Discord, and REPORT A BUG.
 *
 * A bug report is plain text the user reads before it goes anywhere: what
 * they typed, VPuppet's version and build, the system (OS, Linux distro and
 * session, GPU, webview), tracking and camera state, the model's technical
 * summary and the recent status log. No model files or names, images, camera
 * frames or settings secrets; the user's name is taken out of file paths.
 * Nothing is sent from here: COPY REPORT / SAVE REPORT, then the user pastes
 * or attaches it on the Discord.
 */
import { t } from '../i18n';
import { invoke, isTauri } from './platform';
import { mcpLog, type McpBridge } from './mcpBridge';

export const DISCORD_URL = 'https://discord.gg/VYNfZ9quAK';

/** Mirrors `report::SystemInfo` (src-tauri/src/report.rs). */
export interface SystemInfo {
  app_version: string;
  os: string;
  arch: string;
  os_version: string | null;
  distro: string | null;
  session: string | null;
  desktop: string | null;
  appimage: boolean;
  steam: boolean;
  steam_runtime: boolean;
  demo_build: boolean;
}

export interface LogLine {
  t: string;
  text: string;
  err: boolean;
}

export interface ReportInput {
  note: string;
  now: Date;
  sys: SystemInfo | null;
  userAgent: string;
  language: string;
  screen: string;
  gpu: string | null;
  /** `app_status` data (the model's name and id are dropped here). */
  status: Record<string, unknown> | null;
  /** `tracking_stats` data. */
  tracking: Record<string, unknown> | null;
  /** Video / audio inputs the webview can see (counts only, no labels). */
  devices: { cameras: number; mics: number } | null;
  log: LogLine[];
}

/**
 * Take the user's name out of file paths: /Users/x/, /home/x/, C:\Users\x\
 * (and file:// URLs of them) become ~/ .
 */
export function scrubPaths(s: string): string {
  return s
    .replace(/(file:\/\/)?\/(Users|home)\/[^/\s"'`]+/g, '~')
    .replace(/(file:\/\/\/?)?[A-Za-z]:[\\/](Users|Documents and Settings)[\\/][^\\/\s"'`]+/g, '~');
}

const yes = (b: boolean) => (b ? 'yes' : 'no');
const json = (v: unknown) => JSON.stringify(v);

/** The report as text (Markdown-ish, so it reads well pasted into Discord). */
export function buildReport(i: ReportInput): string {
  const L: string[] = [];
  const s = i.sys;
  L.push('**VPuppet bug report**', '');
  L.push('**What happened**', i.note.trim() || '(not filled in)', '');

  L.push('**VPuppet**');
  L.push(`- version: ${s?.app_version ?? 'unknown (browser build)'}${s?.demo_build ? ' (demo build)' : ''}`);
  if (s) L.push(`- started from Steam: ${yes(s.steam)}`);
  const st = i.status;
  if (st) {
    L.push(`- screen: ${st.screen ?? '?'}; render fps: ${st.renderFps ?? '?'}; library models: ${st.library ?? '?'}`);
    if (st.demo) L.push(`- demo: ${json(st.demo)}`);
    if (st.demoLocked !== undefined) L.push(`- demo locked: ${st.demoLocked}`);
    if (st.outputs) L.push(`- outputs: ${json(st.outputs)}`);
  }
  L.push('');

  L.push('**System**');
  if (s) {
    L.push(`- OS: ${s.os} ${s.os_version ?? ''} (${s.arch})`.replace('  ', ' '));
    if (s.os === 'linux') {
      L.push(`- distro: ${s.distro ?? '?'}; session: ${s.session ?? '?'}; desktop: ${s.desktop ?? '?'}`);
      L.push(`- AppImage: ${yes(s.appimage)}; Steam runtime container: ${yes(s.steam_runtime)}`);
    }
  }
  L.push(`- GPU: ${i.gpu ?? 'unknown'}`);
  L.push(`- webview: ${i.userAgent}`);
  L.push(`- language: ${i.language}; screen: ${i.screen}`);
  if (i.devices) L.push(`- cameras seen: ${i.devices.cameras}; microphones seen: ${i.devices.mics}`);
  L.push('');

  const tr = i.tracking;
  if (tr) {
    L.push('**Tracking**');
    L.push(`- mode: ${tr.mode}; state: ${tr.state}; source: ${tr.source}; runs on: ${tr.where ?? '?'} (${tr.delegate ?? '?'})`);
    for (const k of ['face', 'body', 'hands'] as const) if (tr[k]) L.push(`- ${k}: ${json(tr[k])}`);
    L.push('');
  }

  const model = st?.model as Record<string, unknown> | null | undefined;
  L.push('**Model on the stage**');
  if (model) {
    const { name: _n, id: _id, author: _a, ...rest } = model;
    void _n;
    void _id;
    void _a;
    L.push(`- ${json(rest)}`);
  } else L.push('- none');
  L.push('');

  L.push(`**Recent log** (newest last; ! = error)`);
  L.push('```');
  for (const l of i.log) L.push(`${l.t.slice(11, 19)} ${l.err ? '!' : ' '} ${l.text.replace(/\s+/g, ' ').slice(0, 300)}`);
  if (!i.log.length) L.push('(empty)');
  L.push('```');
  L.push(`_${i.now.toISOString()}_`);
  return scrubPaths(L.join('\n'));
}

/** The GPU's name, from a throwaway WebGL context. */
export function gpuName(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return null;
  }
}

async function deviceCounts(): Promise<{ cameras: number; mics: number } | null> {
  try {
    const d = await navigator.mediaDevices.enumerateDevices();
    return { cameras: d.filter((x) => x.kind === 'videoinput').length, mics: d.filter((x) => x.kind === 'audioinput').length };
  } catch {
    return null;
  }
}

let sysCache: SystemInfo | null = null;
/** `system_info` from Rust (cached); null in the browser build. */
export async function systemInfo(): Promise<SystemInfo | null> {
  if (!isTauri) return null;
  return (sysCache ??= await invoke<SystemInfo>('system_info').catch(() => null));
}

export interface HelpDeps {
  mcp: McpBridge;
  /** Open the Discord invite in the browser (the library backend's openLink). */
  openLink(which: 'discord', url: string): Promise<void>;
  setStatus(msg: string, err?: boolean): void;
  /** SEND CRASH REPORTS (src/app/crash.ts). */
  crash: { available: boolean; get(): boolean; set(on: boolean): Promise<void> };
}

/** Collect everything and build the report text. */
export async function collectReport(deps: Pick<HelpDeps, 'mcp'>, note: string): Promise<string> {
  const data = async (tool: string) => ((await deps.mcp.call(tool).catch(() => null))?.data as Record<string, unknown> | undefined) ?? null;
  const [sys, status, tracking, devices] = await Promise.all([systemInfo(), data('app_status'), data('tracking_stats'), deviceCounts()]);
  return buildReport({
    note,
    now: new Date(),
    sys,
    userAgent: navigator.userAgent,
    language: navigator.language,
    screen: `${screen.width}x${screen.height} @${window.devicePixelRatio}x, window ${innerWidth}x${innerHeight}`,
    gpu: gpuName(),
    status,
    tracking,
    devices,
    log: mcpLog.recent(80),
  });
}

/** Fill the HELP window's block. */
export function mountHelp(root: HTMLElement, deps: HelpDeps): { refresh(): Promise<void> } {
  root.innerHTML = `
    <h2><span class="idx">?1</span><span>${t('help.community')}</span></h2>
    <p class="help-copy">${t('help.discordCopy')}</p>
    <div class="row btns"><button type="button" class="btn accent help-discord">${t('help.discord')}</button></div>
    <h2><span class="idx">?2</span><span>${t('help.bug')}</span></h2>
    <label class="help-what"><span class="lbl">${t('help.what')}</span>
      <textarea class="help-note" rows="4" spellcheck="true" placeholder="${t('help.whatPlaceholder')}"></textarea></label>
    <p class="help-copy">${t('help.steps')}</p>
    <div class="row btns">
      <button type="button" class="btn accent help-copyrep">${t('help.copy')}</button>
      <button type="button" class="btn help-save">${t('help.save')}</button>
      <button type="button" class="btn help-open">${t('help.openDiscord')}</button>
    </div>
    <p class="help-state mute" aria-live="polite"></p>
    <details class="help-preview"><summary>${t('help.preview')}</summary><pre class="help-text" tabindex="0"></pre></details>
    <p class="mute help-privacy">${t('help.privacy')}</p>
    <h2><span class="idx">?3</span><span>${t('help.crashTitle')}</span></h2>
    <label class="check help-crash"><input type="checkbox" class="help-crash-on" /><span>${t('help.crash')}</span></label>
    <p class="mute help-privacy help-crash-note"></p>`;
  const q = <E extends HTMLElement>(sel: string) => root.querySelector<E>(sel)!;
  const note = q<HTMLTextAreaElement>('.help-note');
  const pre = q<HTMLPreElement>('.help-text');
  const state = q('.help-state');
  const say = (msg: string) => (state.textContent = msg);
  const text = async () => {
    const r = await collectReport(deps, note.value);
    pre.textContent = r;
    return r;
  };
  const openDiscord = () => deps.openLink('discord', DISCORD_URL).catch((e) => deps.setStatus(String(e), true));

  const crashOn = q<HTMLInputElement>('.help-crash-on');
  const crashNote = q('.help-crash-note');
  const renderCrash = () => {
    crashOn.checked = deps.crash.get();
    crashOn.disabled = !deps.crash.available;
    crashNote.textContent = deps.crash.available ? t('help.crashCopy') : t('help.crashUnavailable');
  };
  crashOn.addEventListener('change', () => void deps.crash.set(crashOn.checked).then(renderCrash));
  renderCrash();

  q('.help-discord').addEventListener('click', () => void openDiscord());
  q('.help-open').addEventListener('click', () => void openDiscord());
  q('.help-copyrep').addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const r = await text();
    try {
      await navigator.clipboard.writeText(r);
      const label = btn.textContent;
      btn.textContent = t('help.copied');
      setTimeout(() => (btn.textContent = label), 1200);
      say(t('help.copiedNext'));
    } catch {
      // No clipboard (permissions, old webview): show the text, selected, to copy by hand.
      q<HTMLDetailsElement>('.help-preview').open = true;
      getSelection()?.selectAllChildren(pre);
      say(t('help.copyFailed'));
    }
  });
  q('.help-save').addEventListener('click', async () => {
    const r = await text();
    const name = `vpuppet-bug-report-${new Date().toISOString().slice(0, 10)}`;
    if (!isTauri) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([r], { type: 'text/plain' }));
      a.download = `${name}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      return;
    }
    const path = await invoke<string | null>('report_save', { name, text: r }).catch((e: unknown) => {
      say(String(e));
      return null;
    });
    if (path) say(t('help.saved', { path: scrubPaths(path) }));
  });
  q<HTMLDetailsElement>('.help-preview').addEventListener('toggle', (e) => {
    if ((e.currentTarget as HTMLDetailsElement).open) void text();
  });
  return {
    refresh: async () => {
      state.textContent = '';
      if (q<HTMLDetailsElement>('.help-preview').open) await text();
    },
  };
}
