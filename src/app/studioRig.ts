/**
 * The STUDIO's rig sections (src/app/studioUi.ts):
 *
 *  4 APPLY TO A RIG: import a humanoid GLB / FBX (Mixamo, Unreal, Unity, Daz,
 *    Rigify, VRM), see what was detected, preview the bake on it, export GLB.
 *  5 BONES: per humanoid bone, which of the rig's nodes it drives and a
 *    rotation offset: how SlimeVR's (or the webcam's) solved bone should sit
 *    on this rig. Offsets mirror to the other side with one click. The mapped
 *    bones show as markers on the rig; click one to jump to its row.
 *
 * Maps and offsets are saved per rig (src/mocap/rigs.ts).
 */
import { Box3, Group, Mesh, MeshBasicMaterial, Raycaster, SphereGeometry, Vector2, Vector3, type Object3D } from 'three';
import { t, type Key } from '../i18n';
import type { RigClip, RigRootMotion } from '../anim/retargetToRig';
import type { BakedTake } from '../mocap/bake';
import { applyToRig, exportRigGlb, loadRig, mirrorOffset, newRigEntry, rigExt, saveGlb, type LoadedRig, type Offset, type RigBackend, type RigEntry } from '../mocap/rigs';
import type { Viewer } from '../scene/viewer';

/** The bones the editor lists (fingers follow the automatic map). */
export const EDIT_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
] as const;

export interface RigPanelDeps {
  viewer: Viewer;
  rigs: RigBackend;
  /** Ask the user for a rig file. */
  pickFile(): Promise<{ name: string; bytes: ArrayBuffer; path: string | null } | null>;
  setState(key: Key, vars?: Record<string, string | number>, err?: boolean): void;
  /** Show or hide the VRM preview model (hidden while the rig is shown). */
  showModel(on: boolean): void;
  /** The Steam demo has ended: exports are refused. */
  demoLocked(): boolean;
}

export interface RigPanel {
  readonly el: HTMLElement;
  readonly loaded: LoadedRig | null;
  readonly clip: RigClip | null;
  setBake(b: BakedTake | null): void;
  /** Pose the rig preview at `time` seconds into the bake. */
  pose(time: number): void;
  select(id: string): Promise<void>;
  importBytes(name: string, bytes: ArrayBuffer, path?: string | null): Promise<RigEntry>;
  /** Save through the Save dialog (desktop) or a download (browser). */
  exportGlb(): Promise<string | null>;
  /** The export as bytes with the panel's current choices, or null without a bake and a rig. */
  exportBytes(): Promise<{ name: string; glb: ArrayBuffer; face: boolean } | null>;
  /** Set export choices (MCP); unspecified ones stay as they are. */
  configure(o: { rootMotion?: RigRootMotion; skeletonOnly?: boolean; face?: boolean }): void;
  /** The imported rigs. */
  readonly entries: readonly RigEntry[];
  refresh(): Promise<void>;
  hide(): void;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function mountRigPanel(deps: RigPanelDeps): RigPanel {
  const el = document.createElement('div');
  el.innerHTML = `
    <section class="block">
      <h2><span class="idx">4</span><span>${t('studio.rig')}</span></h2>
      <div class="row"><select class="sr-rig" aria-label="${t('studio.rig')}"></select></div>
      <div class="row btns"><button type="button" class="btn sr-import">${t('studio.importRig')}</button></div>
      <div class="row"><span class="lbl">${t('studio.detected')}</span><span class="val sr-detected">-</span></div>
      <div class="row"><span class="lbl">${t('studio.preview')}</span>
        <div class="seg sr-view" role="radiogroup" aria-label="${t('studio.preview')}">
          <button type="button" data-value="model" class="on">${t('studio.model')}</button><button type="button" data-value="rig">${t('studio.rigShort')}</button>
        </div></div>
      <label class="row"><span class="lbl">${t('studio.rootMotion')}</span>
        <select class="sr-root"><option value="inplace">${t('studio.root.inplace')}</option><option value="full">${t('studio.root.full')}</option><option value="off">${t('studio.root.off')}</option></select></label>
      <label class="check"><input type="checkbox" class="sr-skel" /><span>${t('studio.skeletonOnly')}</span></label>
      <label class="check"><input type="checkbox" class="sr-face" checked /><span class="sr-face-lbl">${t('studio.face')}</span></label>
      <div class="row btns"><button type="button" class="btn accent sr-export" disabled>${t('studio.exportGlb')}</button></div>
    </section>
    <section class="block sr-bones-block">
      <h2><span class="idx">5</span><span>${t('studio.bones')}</span></h2>
      <p class="note mute">${t('studio.bonesNote')}</p>
      <div class="sr-bones"></div>
    </section>`;
  const q = <T extends HTMLElement>(s: string) => el.querySelector(s) as T;
  const ui = {
    rig: q<HTMLSelectElement>('.sr-rig'),
    detected: q<HTMLElement>('.sr-detected'),
    root: q<HTMLSelectElement>('.sr-root'),
    skel: q<HTMLInputElement>('.sr-skel'),
    face: q<HTMLInputElement>('.sr-face'),
    faceLbl: q<HTMLElement>('.sr-face-lbl'),
    exp: q<HTMLButtonElement>('.sr-export'),
    bones: q<HTMLElement>('.sr-bones'),
    bonesBlock: q<HTMLElement>('.sr-bones-block'),
  };

  let entries: RigEntry[] = [];
  let loaded: LoadedRig | null = null;
  let bytes: ArrayBuffer | null = null;
  let baked: BakedTake | null = null;
  let clip: RigClip | null = null;
  let view: 'model' | 'rig' = 'model';
  let selected: string | null = null;
  const holder = new Group(); // the rig preview and its markers, in the studio scene
  holder.visible = false;
  deps.viewer.scene.add(holder);
  const markers = new Group();
  holder.add(markers);
  const nodeByName = new Map<string, Object3D>();
  const markerMat = new MeshBasicMaterial({ color: 0xffffff, depthTest: false });
  const markerOn = new MeshBasicMaterial({ color: 0xff3b00, depthTest: false });

  async function refreshList(): Promise<void> {
    entries = await deps.rigs.loadIndex().catch(() => []);
    ui.rig.innerHTML =
      `<option value="">${t('studio.noRig')}</option>` +
      entries.map((e) => `<option value="${e.id}"${loaded?.entry.id === e.id ? ' selected' : ''}>${esc(e.name)}</option>`).join('');
  }

  async function saveEntry(e: RigEntry): Promise<void> {
    entries = entries.filter((x) => x.id !== e.id).concat(e);
    await deps.rigs.saveIndex(entries);
  }

  function recompute(): void {
    clip = baked && loaded ? applyToRig(baked.clip, loaded, ui.root.value as RigRootMotion) : null;
    ui.exp.disabled = !clip;
  }

  function placeRig(): void {
    holder.remove(...holder.children.filter((c) => c !== markers));
    markers.clear();
    nodeByName.clear();
    if (!loaded) return;
    holder.add(loaded.root);
    loaded.root.traverse((o) => o.name && nodeByName.set(o.name, o));
    // Stand it where the VRM stands: feet on y = 0, scaled to the same height as a 1.6 m figure would read.
    loaded.root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(loaded.root);
    const h = box.max.y - box.min.y || 1;
    const r = Math.max(0.006, 0.012 * h);
    for (const [bone, node] of loaded.target.nodes) {
      if (!(EDIT_BONES as readonly string[]).includes(bone)) continue;
      const m = new Mesh(new SphereGeometry(r, 10, 8), bone === selected ? markerOn : markerMat);
      m.renderOrder = 10;
      m.userData = { bone, node };
      markers.add(m);
    }
  }

  function setView(v: 'model' | 'rig'): void {
    view = v === 'rig' && loaded ? 'rig' : 'model';
    for (const b of el.querySelectorAll<HTMLElement>('.sr-view button')) b.classList.toggle('on', b.dataset.value === view);
    holder.visible = view === 'rig';
    deps.showModel(view === 'model');
    if (view === 'rig' && loaded) {
      loaded.root.updateMatrixWorld(true);
      const box = new Box3().setFromObject(loaded.root);
      const c = box.getCenter(new Vector3());
      const size = box.getSize(new Vector3()).length();
      const cam = deps.viewer.camera;
      deps.viewer.controls.target.copy(c);
      cam.position.copy(c).add(new Vector3(0.55, 0.15, 1).normalize().multiplyScalar(size * 1.6));
      cam.near = size / 200;
      cam.far = size * 50;
      cam.updateProjectionMatrix();
      deps.viewer.controls.update();
    }
  }

  function renderBones(): void {
    ui.bonesBlock.hidden = !loaded;
    if (!loaded) return;
    const e = loaded.entry;
    const opts = (cur: string) => `<option value="">${t('studio.unmapped')}</option>` + loaded!.nodeNames.map((n) => `<option${n === cur ? ' selected' : ''}>${esc(n)}</option>`).join('');
    ui.bones.innerHTML = EDIT_BONES.map((b) => {
      const node = loaded!.target.nodes.get(b)?.name ?? '';
      const o = e.offsets[b] ?? [0, 0, 0];
      return `<div class="sr-bone${b === selected ? ' on' : ''}" data-bone="${b}">
        <span class="lbl">${b}</span>
        <select class="sr-node" aria-label="${b}">${opts(node)}</select>
        <span class="sr-off">${[0, 1, 2].map((i) => `<input type="number" step="5" value="${o[i]}" data-i="${i}" aria-label="${b} ${'XYZ'[i]}" />`).join('')}
        <button type="button" class="btn ghost sr-mirror" title="${t('studio.mirrorTitle')}">⇄</button></span>
      </div>`;
    }).join('');
  }

  async function select(id: string): Promise<void> {
    const e = entries.find((x) => x.id === id);
    if (!e) {
      loaded = null;
      bytes = null;
      clip = null;
      ui.detected.textContent = '-';
      syncFace();
      placeRig();
      setView('model');
      renderBones();
      ui.exp.disabled = true;
      return;
    }
    deps.setState('studio.loadingRig');
    bytes = await deps.rigs.read(e.id, e.ext);
    loaded = await loadRig(e, bytes);
    ui.detected.textContent = t('studio.detectedVal', { family: e.family.toUpperCase(), pct: Math.round(e.score * 100) });
    ui.detected.classList.toggle('status-err', e.score < 0.75);
    syncFace();
    placeRig();
    recompute();
    renderBones();
    setView('rig');
    deps.setState(e.score < 0.75 ? 'studio.weakMatch' : 'studio.rigReady', { name: e.name }, e.score < 0.75);
  }

  async function reload(): Promise<void> {
    if (!loaded || !bytes) return;
    const e = loaded.entry;
    loaded = await loadRig(e, bytes);
    placeRig();
    recompute();
    renderBones();
    setView(view);
  }

  async function importBytes(name: string, data: ArrayBuffer, path: string | null = null): Promise<RigEntry> {
    const ext = rigExt(name);
    if (!ext) throw new Error(t('studio.badRigFile'));
    const { entry } = await newRigEntry(name, ext, data);
    const known = entries.find((x) => x.id === entry.id);
    if (!known) {
      if (path && deps.rigs.importPath) await deps.rigs.importPath(path, entry.id, ext);
      else await deps.rigs.write(entry.id, ext, new Uint8Array(data));
      await saveEntry(entry);
    }
    await refreshList();
    ui.rig.value = entry.id;
    await select(entry.id);
    return known ?? entry;
  }

  /** The face option: only with the mesh, on a rig with ARKit-named shapes. */
  function syncFace(): void {
    const found = loaded?.face.found ?? 0;
    ui.face.disabled = !found || ui.skel.checked;
    ui.faceLbl.textContent = found ? t('studio.faceFound', { n: found }) : t('studio.faceNone');
  }

  async function exportBytes(): Promise<{ name: string; glb: ArrayBuffer; face: boolean } | null> {
    if (!loaded || !clip || !baked) return null;
    if (deps.demoLocked()) throw new Error(t('studio.demoLocked'));
    const name = `${baked.clip.name} - ${loaded.entry.name}`.replace(/[\\/:*?"<>|]/g, '_');
    const face = ui.face.checked && !ui.face.disabled ? baked.arkit : undefined;
    const glb = await exportRigGlb(loaded, clip, { name: baked.clip.name, skeletonOnly: ui.skel.checked, face });
    return { name: `${name}.glb`, glb, face: !!face };
  }

  async function exportGlb(): Promise<string | null> {
    const out = await exportBytes();
    if (!out) return null;
    const where = await saveGlb(out.name, out.glb);
    if (where) deps.setState('studio.exported', { path: where });
    return where;
  }

  // ---------------------------------------------------------------- events
  ui.rig.addEventListener('change', () => void select(ui.rig.value).catch((e) => deps.setState('studio.error', { error: String(e) }, true)));
  q<HTMLButtonElement>('.sr-import').addEventListener('click', async () => {
    const f = await deps.pickFile();
    if (f) await importBytes(f.name, f.bytes, f.path).catch((e) => deps.setState('studio.error', { error: (e as Error).message }, true));
  });
  ui.skel.addEventListener('change', syncFace);
  ui.exp.addEventListener('click', () => void exportGlb().catch((e) => deps.setState('studio.error', { error: String(e) }, true)));
  ui.root.addEventListener('change', recompute);
  el.querySelector('.sr-view')!.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (b) setView(b.dataset.value as 'model' | 'rig');
  });
  ui.bones.addEventListener('change', async (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.sr-bone');
    if (!row || !loaded) return;
    const bone = row.dataset.bone!;
    const entry = loaded.entry;
    if ((e.target as HTMLElement).classList.contains('sr-node')) {
      entry.map = { ...entry.map, [bone]: (e.target as HTMLSelectElement).value };
      await saveEntry(entry);
      await reload();
    } else {
      const vals = [...row.querySelectorAll<HTMLInputElement>('.sr-off input')].map((i) => Number(i.value) || 0) as Offset;
      entry.offsets = { ...entry.offsets, [bone]: vals };
      await saveEntry(entry);
      recompute();
    }
  });
  ui.bones.addEventListener('click', async (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('.sr-bone');
    if (!row || !loaded) return;
    selected = row.dataset.bone!;
    if ((e.target as HTMLElement).closest('.sr-mirror')) {
      const [other, o] = mirrorOffset(selected, loaded.entry.offsets[selected] ?? [0, 0, 0]);
      loaded.entry.offsets = { ...loaded.entry.offsets, [other]: o };
      await saveEntry(loaded.entry);
      recompute();
      renderBones();
    } else {
      for (const r of ui.bones.querySelectorAll<HTMLElement>('.sr-bone')) r.classList.toggle('on', r.dataset.bone === selected);
    }
    for (const m of markers.children as Mesh[]) m.material = m.userData.bone === selected ? markerOn : markerMat;
  });
  // Click a marker on the rig: select its row.
  const ray = new Raycaster();
  deps.viewer.renderer.domElement.addEventListener('pointerdown', (ev) => {
    if (view !== 'rig' || !markers.children.length) return;
    const r = deps.viewer.renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), deps.viewer.camera);
    const hit = ray.intersectObjects(markers.children, false)[0];
    if (!hit) return;
    selected = hit.object.userData.bone as string;
    for (const m of markers.children as Mesh[]) m.material = m.userData.bone === selected ? markerOn : markerMat;
    const row = ui.bones.querySelector<HTMLElement>(`[data-bone="${selected}"]`);
    for (const x of ui.bones.querySelectorAll<HTMLElement>('.sr-bone')) x.classList.toggle('on', x === row);
    row?.scrollIntoView({ block: 'nearest' });
  });

  void refreshList();
  renderBones();

  const _p = new Vector3();
  return {
    el,
    get loaded() {
      return loaded;
    },
    get clip() {
      return clip;
    },
    setBake(b) {
      baked = b;
      recompute();
    },
    pose(time) {
      if (!loaded || view !== 'rig') return;
      if (clip) {
        const f = Math.min(clip.frames - 1, Math.max(0, Math.round(time * clip.fps)));
        for (const [name, arr] of clip.rotations) nodeByName.get(name)?.quaternion.fromArray(arr, f * 4);
        if (clip.hips) nodeByName.get(clip.hips.node)?.position.fromArray(clip.hips.positions, f * 3);
      }
      loaded.root.updateMatrixWorld(true);
      for (const m of markers.children) {
        (m.userData.node as Object3D).getWorldPosition(_p);
        m.position.copy(holder.worldToLocal(_p));
      }
    },
    select,
    importBytes,
    exportGlb,
    exportBytes,
    configure(o) {
      if (o.rootMotion) ui.root.value = o.rootMotion;
      if (o.skeletonOnly !== undefined) ui.skel.checked = o.skeletonOnly;
      if (o.face !== undefined) ui.face.checked = o.face;
      syncFace();
      recompute();
    },
    get entries() {
      return entries;
    },
    refresh: refreshList,
    hide() {
      holder.visible = false;
    },
  };
}
