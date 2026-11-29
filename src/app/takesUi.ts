/**
 * RECORD (top bar, X) and the TAKES window (J): start and stop mocap takes,
 * list, rename and delete them. Owns the Recorder; main.ts, vmcInUi.ts and
 * the motion hotkeys feed it through `recorder`.
 */
import { t } from '../i18n';
import { Recorder, type TakeStart } from '../mocap/recorder';
import { defaultTakes, type TakeBackend, type TakeMeta } from '../mocap/takes';
import { isTauri } from './platform';

export interface TakesDeps {
  /** What the stage is doing right now (model, mode, VMC IN...), for the take's meta. */
  info(): Omit<TakeStart, 'name'>;
  setStatus(s: string, err?: boolean): void;
  button: HTMLButtonElement;
  mount: HTMLElement | null;
  backend?: TakeBackend;
  /** Open a take in the STUDIO. */
  onOpen?(id: string): void;
}

export interface TakesUi {
  readonly recorder: Recorder;
  readonly backend: TakeBackend;
  toggle(): Promise<TakeMeta | null>;
  start(): Promise<TakeMeta>;
  stop(): Promise<TakeMeta | null>;
  list(): Promise<TakeMeta[]>;
  refresh(): Promise<void>;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function mountTakes(deps: TakesDeps): TakesUi {
  const backend = deps.backend ?? defaultTakes();
  const recorder = new Recorder(backend);
  const btn = deps.button;
  const label = btn.querySelector<HTMLElement>('.rec-label');
  const root = deps.mount ?? document.createElement('div');
  root.innerHTML = `
    <p class="note mute">${t('mocap.note')}</p>
    <div class="row btns"><button type="button" class="btn accent tk-rec"></button></div>
    <ol class="takes-list"></ol>
    <p class="note mute tk-where"></p>`;
  const recBtn = root.querySelector<HTMLButtonElement>('.tk-rec')!;
  const listEl = root.querySelector<HTMLElement>('.takes-list')!;
  const where = root.querySelector<HTMLElement>('.tk-where')!;
  let takes: TakeMeta[] = [];
  let armed: string | null = null; // the take whose DELETE was clicked once
  let ticker: ReturnType<typeof setInterval> | null = null;

  function paint(): void {
    const on = recorder.recording;
    btn.classList.toggle('rec-on', on);
    btn.setAttribute('aria-pressed', String(on));
    const text = on ? `● ${clock(recorder.elapsed)}` : t('mocap.rec');
    if (label) label.textContent = text;
    recBtn.textContent = on ? `${t('mocap.stop')} ${clock(recorder.elapsed)}` : t('mocap.recordNow');
  }

  function render(): void {
    listEl.innerHTML = takes.length
      ? takes
          .map((m) => {
            const src = [m.counts.webcam ? `${t('mocap.src.webcam')} ${m.counts.webcam}` : '', m.counts.vmc ? `VMC ${m.counts.vmc}` : '', m.counts.events ? `${t('mocap.src.events')} ${m.counts.events}` : '']
              .filter(Boolean)
              .join(' · ');
            const when = new Date(m.createdAt).toLocaleString();
            return `<li class="take" data-id="${m.id}">
              <input class="tk-name" value="${esc(m.name)}" aria-label="${t('mocap.rename')}" spellcheck="false" />
              <span class="val">${m.recording ? t('mocap.unfinished') : clock(m.duration)}</span>
              ${deps.onOpen && !m.recording ? `<button type="button" class="btn accent tk-studio">${t('mocap.openStudio')}</button>` : ''}
              <span class="mute tk-meta">${esc(m.avatar.name ?? '-')} · ${esc(when)}${src ? ` · ${esc(src)}` : ''}</span>
              <button type="button" class="btn ghost tk-del">${armed === m.id ? t('mocap.deleteSure') : t('mocap.delete')}</button>
            </li>`;
          })
          .join('')
      : `<li class="mute">${t('mocap.empty')}</li>`;
  }

  async function refresh(): Promise<void> {
    try {
      takes = await backend.list();
    } catch (e) {
      deps.setStatus(t('mocap.error', { error: String(e) }), true);
    }
    render();
  }

  async function start(): Promise<TakeMeta> {
    const n = (await backend.list().catch(() => [])).length + 1;
    const meta = await recorder.start({ ...deps.info(), name: t('mocap.defaultName', { n }) });
    ticker = setInterval(() => {
      paint();
      if (recorder.error) deps.setStatus(t('mocap.error', { error: recorder.error }), true);
    }, 250);
    paint();
    deps.setStatus(t('mocap.started'));
    return meta;
  }

  async function stop(): Promise<TakeMeta | null> {
    if (ticker) clearInterval(ticker);
    ticker = null;
    const meta = await recorder.stop();
    paint();
    if (meta) deps.setStatus(recorder.error ? t('mocap.error', { error: recorder.error }) : t('mocap.saved', { name: meta.name, time: clock(meta.duration) }), !!recorder.error);
    await refresh();
    return meta;
  }

  const toggle = () => (recorder.recording ? stop() : start());

  btn.addEventListener('click', () => void toggle());
  recBtn.addEventListener('click', () => void toggle());
  listEl.addEventListener('change', async (e) => {
    const input = (e.target as HTMLElement).closest<HTMLInputElement>('.tk-name');
    const id = input?.closest<HTMLElement>('.take')?.dataset.id;
    const m = takes.find((x) => x.id === id);
    if (!input || !m) return;
    const name = input.value.trim() || m.name;
    await backend.writeMeta({ ...m, name }).catch((err) => deps.setStatus(t('mocap.error', { error: String(err) }), true));
    await refresh();
  });
  listEl.addEventListener('click', async (e) => {
    const open = (e.target as HTMLElement).closest('.tk-studio');
    const openId = open?.closest<HTMLElement>('.take')?.dataset.id;
    if (open && openId) return deps.onOpen?.(openId);
    const del = (e.target as HTMLElement).closest('.tk-del');
    const id = del?.closest<HTMLElement>('.take')?.dataset.id;
    if (!del || !id) return;
    if (armed !== id) {
      armed = id;
      render();
      return;
    }
    armed = null;
    if (recorder.meta?.id === id && recorder.recording) await stop();
    await backend.remove(id).catch((err) => deps.setStatus(t('mocap.error', { error: String(err) }), true));
    await refresh();
  });

  if (isTauri) {
    import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<string>('takes_location'))
      .then((p) => (where.textContent = t('mocap.where', { path: p })))
      .catch(() => {});
  } else where.textContent = t('mocap.browserOnly');

  paint();
  void refresh();
  return { recorder, backend, toggle, start, stop, list: () => backend.list(), refresh };
}
