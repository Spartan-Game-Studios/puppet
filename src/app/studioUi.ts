/**
 * STUDIO: turn a take into an animation. Pick what the bake uses (the
 * webcam stream, the VMC stream and which body parts VMC drives, the span),
 * BAKE (src/mocap/bake.ts, replaying the take through VPuppet's own solvers
 * on an off-stage copy of the model), watch it on the studio's own stage,
 * then SAVE AS CLIP (a GLB on VPuppet's skeleton, src/mocap/clipGlb.ts, into
 * the MOTION library, usable as an emote or idle).
 *
 * A full screen like HOME (body.on-studio). Opened from the TAKES window.
 */
import { t, type Key } from '../i18n';
import { bindClip, toVrmBone, type BoundClip } from '../anim/retarget';
import { targetRig } from '../anim/target';
import { bakeTake, type BakedTake } from '../mocap/bake';
import { bakedToGlb } from '../mocap/clipGlb';
import { readTake, type Take, type TakeBackend } from '../mocap/takes';
import { loadAvatar, type Avatar } from '../scene/avatar';
import { Viewer } from '../scene/viewer';
import type { PhysicsSettings } from '../physics/stableSprings';
import type { FaceProcessor } from '../tracking/faceProcessor';
import { REGIONS, type Region, type RegionSources } from '../vmc/vmcInput';
import { Quaternion, Vector3 } from 'three';
import { clock } from './takesUi';
import { mountRigPanel, type RigPanel } from './studioRig';
import type { RigBackend } from '../mocap/rigs';

export interface StudioDeps {
  takes: TakeBackend;
  /** A library model's bytes, or null when it isn't in the library (any more). */
  readModel(id: string): Promise<ArrayBuffer | null>;
  /** The model on the stage, the fallback when the take's model is gone. */
  currentModel(): { buf: ArrayBuffer; name: string } | null;
  physics(): PhysicsSettings;
  /** The stage's face settings, so the bake processes the face as it was live. */
  face(): { calibration: FaceProcessor['calibration']; gains: FaceProcessor['gains']; smoothing: number };
  importClip(name: string, bytes: ArrayBuffer): Promise<void>;
  setStatus(s: string, err?: boolean): void;
  /** Leaving the studio (back to the stage). */
  onClose?(): void;
  /** Imported rigs (src/mocap/rigs.ts) and how to ask for one. */
  rigs: RigBackend;
  pickRigFile(): Promise<{ name: string; bytes: ArrayBuffer; path: string | null } | null>;
  /** The Steam demo has ended: exports are refused. */
  demoLocked(): boolean;
}

export interface Studio {
  open(takeId: string): Promise<void>;
  close(): void;
  readonly visible: boolean;
  /** For tests and MCP: bake with the current choices and resolve with the result. */
  bake(): Promise<BakedTake | null>;
  saveAsClip(name?: string): Promise<void>;
  /** Sections 4 and 5: the imported rig, its bone map and offsets, export. */
  readonly rig: RigPanel;
}

const REGION_KEY: Record<Region, Key> = {
  face: 'vmcin.region.face',
  head: 'vmcin.region.head',
  torso: 'vmcin.region.torso',
  arms: 'vmcin.region.arms',
  fingers: 'vmcin.region.fingers',
  legs: 'vmcin.region.legs',
};

export function mountStudio(deps: StudioDeps): Studio {
  const root = document.createElement('section');
  root.className = 'studio';
  root.id = 'studio';
  root.setAttribute('aria-label', t('studio.title'));
  root.innerHTML = `
    <div class="studio-bar">
      <h2 class="home-title"><span class="idx">J2</span><span>${t('studio.title')}</span><span class="home-count st-take"></span></h2>
      <div class="grow"></div>
      <button type="button" class="btn st-close">${t('studio.close')} <kbd>ESC</kbd></button>
    </div>
    <div class="studio-body">
      <aside class="studio-side">
        <section class="block">
          <h2><span class="idx">1</span><span>${t('studio.source')}</span></h2>
          <div class="row"><span class="lbl">${t('studio.model')}</span><span class="val st-model">-</span></div>
          <label class="check"><input type="checkbox" class="st-webcam" /><span>${t('studio.useWebcam')}</span></label>
          <label class="check"><input type="checkbox" class="st-vmc" /><span>${t('studio.useVmc')}</span></label>
          <h3>${t('studio.vmcDrives')}</h3>
          ${REGIONS.map(
            (r) => `<div class="row"><span class="lbl">${t(REGION_KEY[r])}</span>
              <div class="seg st-region" data-region="${r}" role="radiogroup" aria-label="${t(REGION_KEY[r])}">
                <button type="button" data-value="webcam">${t('vmcin.webcam')}</button><button type="button" data-value="vmc">VMC</button>
              </div></div>`,
          ).join('')}
        </section>
        <section class="block">
          <h2><span class="idx">2</span><span>${t('studio.span')}</span></h2>
          <label class="row"><span class="lbl">${t('studio.from')}</span><input type="number" class="st-from" min="0" step="0.1" /></label>
          <label class="row"><span class="lbl">${t('studio.to')}</span><input type="number" class="st-to" min="0" step="0.1" /></label>
          <div class="row btns"><button type="button" class="btn accent st-bake">${t('studio.bake')}</button></div>
          <div class="row"><span class="lbl">${t('studio.state')}</span><span class="val st-state">-</span></div>
        </section>
        <section class="block">
          <h2><span class="idx">3</span><span>${t('studio.use')}</span></h2>
          <label class="row"><span class="lbl">${t('studio.clipName')}</span><input type="text" class="st-name" spellcheck="false" /></label>
          <div class="row btns"><button type="button" class="btn st-save" disabled>${t('studio.saveClip')}</button></div>
          <p class="note mute">${t('studio.saveNote')}</p>
        </section>
      </aside>
      <div class="studio-main">
        <div class="studio-stage"></div>
        <div class="studio-timeline">
          <button type="button" class="btn st-play" disabled>${t('studio.play')}</button>
          <input type="range" class="st-scrub" min="0" max="1" step="0.001" value="0" disabled aria-label="${t('studio.time')}" />
          <span class="val st-time">0:00 / 0:00</span>
        </div>
      </div>
    </div>`;
  (document.querySelector('.app') ?? document.body).appendChild(root);

  const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
  const el = {
    take: q<HTMLElement>('.st-take'),
    model: q<HTMLElement>('.st-model'),
    webcam: q<HTMLInputElement>('.st-webcam'),
    vmc: q<HTMLInputElement>('.st-vmc'),
    from: q<HTMLInputElement>('.st-from'),
    to: q<HTMLInputElement>('.st-to'),
    bake: q<HTMLButtonElement>('.st-bake'),
    state: q<HTMLElement>('.st-state'),
    name: q<HTMLInputElement>('.st-name'),
    save: q<HTMLButtonElement>('.st-save'),
    play: q<HTMLButtonElement>('.st-play'),
    scrub: q<HTMLInputElement>('.st-scrub'),
    time: q<HTMLElement>('.st-time'),
  };
  const viewer = new Viewer(q<HTMLElement>('.studio-stage'));
  const rig = mountRigPanel({
    viewer,
    rigs: deps.rigs,
    pickFile: deps.pickRigFile,
    setState: (k, v, err) => setState(k, v, err),
    showModel: (on) => {
      if (avatar) avatar.vrm.scene.visible = on;
    },
    demoLocked: deps.demoLocked,
  });
  q<HTMLElement>('.studio-side').appendChild(rig.el);

  let take: Take | null = null;
  let avatar: Avatar | null = null;
  let regions: RegionSources | null = null;
  let baked: BakedTake | null = null;
  let bound: BoundClip | null = null;
  let playing = false;
  let cursor = 0; // seconds into the bake
  let last = 0;
  let raf = 0;
  let busy = false;

  function setState(key: Key, vars?: Record<string, string | number>, err = false): void {
    el.state.textContent = t(key, vars);
    el.state.classList.toggle('status-err', err);
  }

  function paintRegions(): void {
    for (const seg of root.querySelectorAll<HTMLElement>('.st-region')) {
      const v = regions?.[seg.dataset.region as Region];
      for (const b of seg.querySelectorAll<HTMLElement>('button')) b.classList.toggle('on', b.dataset.value === v);
      seg.classList.toggle('disabled', !el.vmc.checked);
    }
  }

  function paintTime(): void {
    const dur = bound?.duration ?? 0;
    el.time.textContent = `${clock(cursor)} / ${clock(dur)}`;
    el.scrub.value = String(dur ? cursor / dur : 0);
    el.play.textContent = playing ? t('studio.pause') : t('studio.play');
  }

  /** Show frame `time` of the bake on the studio stage. */
  function pose(time: number): void {
    if (!avatar || !bound) return;
    const f = Math.min(bound.frames - 1, Math.max(0, Math.round(time * bound.fps)));
    const qq = new Quaternion();
    for (const [b, arr] of bound.bones) {
      const n = avatar.bone(b);
      if (n) n.quaternion.copy(toVrmBone(qq.fromArray(arr, f * 4), avatar.isVrm0));
    }
    const em = avatar.vrm.expressionManager;
    if (baked && em) baked.expressions.names.forEach((n, i) => em.setValue(n, baked!.expressions.values[f * baked!.expressions.names.length + i]));
    avatar.vrm.humanoid.update();
    em?.update();
  }

  function loop(now: number): void {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (playing && bound) {
      cursor += dt;
      if (cursor > bound.duration) cursor = 0;
      paintTime();
    }
    pose(cursor);
    rig.pose(cursor);
    viewer.render();
  }

  async function open(takeId: string): Promise<void> {
    document.body.classList.add('on-studio');
    setState('studio.loading');
    baked = bound = null;
    playing = false;
    cursor = 0;
    el.save.disabled = el.play.disabled = el.scrub.disabled = true;
    try {
      take = await readTake(deps.takes, takeId);
    } catch (e) {
      setState('studio.error', { error: String(e) }, true);
      return;
    }
    const m = take.meta;
    el.take.textContent = `${m.name} · ${clock(m.duration)}`;
    el.webcam.checked = take.webcam.length > 0;
    el.webcam.disabled = !take.webcam.length;
    el.vmc.checked = take.vmc.length > 0;
    el.vmc.disabled = !take.vmc.length;
    regions = { ...m.regions };
    el.from.value = '0';
    el.to.value = m.duration.toFixed(1);
    el.from.max = el.to.max = m.duration.toFixed(1);
    el.name.value = m.name;
    paintRegions();
    paintTime();

    // The take's model, else the one on the stage.
    let buf = m.avatar.id ? await deps.readModel(m.avatar.id).catch(() => null) : null;
    let label = m.avatar.name ?? '-';
    if (!buf) {
      const cur = deps.currentModel();
      if (!cur) {
        setState('studio.noModel', undefined, true);
        return;
      }
      buf = cur.buf;
      label = `${cur.name} (${t('studio.stageModel')})`;
    }
    el.model.textContent = label;
    const a = (await loadAvatar(buf.slice(0), deps.physics())).avatar;
    avatar = a;
    viewer.setAvatar(a);
    viewer.frame('full');
    // A three-quarter view: straight from the front, a seated pose reads as standing.
    const c = viewer.controls.target;
    viewer.camera.position.sub(c).applyAxisAngle(new Vector3(0, 1, 0), 0.65).add(c);
    viewer.controls.update();
    setState('studio.ready');
    cancelAnimationFrame(raf);
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function close(): void {
    document.body.classList.remove('on-studio');
    cancelAnimationFrame(raf);
    playing = false;
    rig.hide();
    viewer.setAvatar(null);
    avatar = null;
    deps.onClose?.();
  }

  async function bake(): Promise<BakedTake | null> {
    if (!take || !avatar || busy) return null;
    busy = true;
    el.bake.disabled = true;
    playing = false;
    try {
      const from = Math.max(0, Number(el.from.value) || 0);
      const to = Math.max(from + 0.1, Number(el.to.value) || take.meta.duration);
      // Bake on a fresh copy so the preview model never carries state between bakes.
      const fresh = (await loadAvatar((await modelBytes())!, deps.physics())).avatar;
      baked = await bakeTake(take, fresh, {
        from,
        to,
        webcam: el.webcam.checked,
        vmc: el.vmc.checked,
        regions: regions ?? take.meta.regions,
        face: deps.face(),
        onProgress: (p) => setState('studio.baking', { pct: Math.round(p * 100) }),
      });
      bound = bindClip(baked.clip, targetRig(avatar), { rootMotion: 'off' });
      rig.setBake(baked);
      cursor = 0;
      el.save.disabled = el.play.disabled = el.scrub.disabled = false;
      setState('studio.baked', { frames: baked.frames, secs: (baked.to - baked.from).toFixed(1) });
      paintTime();
      return baked;
    } catch (e) {
      setState('studio.error', { error: (e as Error).message }, true);
      return null;
    } finally {
      busy = false;
      el.bake.disabled = false;
    }
  }

  let bytesCache: { id: string; buf: ArrayBuffer } | null = null;
  async function modelBytes(): Promise<ArrayBuffer | null> {
    const id = take?.meta.avatar.id ?? '';
    if (bytesCache?.id === id) return bytesCache.buf.slice(0);
    const buf = (id ? await deps.readModel(id).catch(() => null) : null) ?? deps.currentModel()?.buf ?? null;
    if (buf) bytesCache = { id, buf };
    return buf?.slice(0) ?? null;
  }

  async function saveAsClip(name?: string): Promise<void> {
    if (!baked || !avatar) return;
    const label = (name ?? el.name.value).trim() || take?.meta.name || 'Take';
    baked.clip.name = label;
    const glb = await bakedToGlb(baked, avatar);
    await deps.importClip(`${label}.glb`, glb);
    setState('studio.saved', { name: label });
  }

  // ---------------------------------------------------------------- events
  root.querySelector('.st-close')!.addEventListener('click', close);
  el.bake.addEventListener('click', () => void bake());
  el.save.addEventListener('click', () => void saveAsClip().catch((e) => setState('studio.error', { error: String(e) }, true)));
  el.play.addEventListener('click', () => {
    playing = !playing;
    paintTime();
  });
  el.scrub.addEventListener('input', () => {
    playing = false;
    cursor = Number(el.scrub.value) * (bound?.duration ?? 0);
    paintTime();
  });
  el.vmc.addEventListener('change', paintRegions);
  root.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.st-region button');
    if (!b || !regions || !el.vmc.checked) return;
    regions[b.closest<HTMLElement>('.st-region')!.dataset.region as Region] = b.dataset.value as 'webcam' | 'vmc';
    paintRegions();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === ' ' && (e.target as HTMLElement).tagName !== 'INPUT' && bound) {
      e.preventDefault();
      playing = !playing;
      paintTime();
    }
  });

  return {
    open,
    close,
    get visible() {
      return document.body.classList.contains('on-studio');
    },
    bake,
    saveAsClip,
    rig,
  };
}

