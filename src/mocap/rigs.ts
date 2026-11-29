/**
 * Rigs for the mocap studio: humanoid characters (GLB / FBX) the user imports
 * to put a baked take on and export it with. Mixamo, Unreal Mannequin, Unity
 * humanoids, Daz Genesis, Rigify, VRM: bones are mapped automatically
 * (src/anim/rigMap.ts) and the user can correct the map and add a rotation
 * offset per bone in the studio (how SlimeVR's solved bones sit on this rig).
 *
 * Desktop: src-tauri/src/rigs.rs (`<appData>/rigs/<sha256>/rig.<ext>` plus an
 * index). Browser and tests: in memory.
 */
import { BufferGeometry, Euler, Float32BufferAttribute, MeshBasicMaterial, Quaternion, Uint16BufferAttribute, type Object3D, type SkinnedMesh } from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { isTauri } from '../app/platform';
import { parseClipFile } from '../anim/library';
import { prepareRig, retargetToRig, toAnimationClip, type RigClip, type RigRootMotion, type RigTarget } from '../anim/retargetToRig';
import type { SourceClip } from '../anim/retarget';
import { sha256Hex } from '../scene/avatar';

export type RigExt = 'glb' | 'fbx';

/** Degrees, XYZ, applied in the bone's canonical frame (+Y up, facing +Z) before retargeting. */
export type Offset = [number, number, number];

export interface RigEntry {
  /** SHA-256 of the file. */
  id: string;
  ext: RigExt;
  name: string;
  /** Detected family and how much of the core skeleton it found (0..1). */
  family: string;
  score: number;
  /** The user's corrections: VRM bone -> rig node name ('' = leave unmapped). Unlisted bones use the detected map. */
  map: Record<string, string>;
  offsets: Record<string, Offset>;
}

export interface RigBackend {
  write(id: string, ext: RigExt, bytes: Uint8Array): Promise<void>;
  importPath?(path: string, id: string, ext: RigExt): Promise<boolean>;
  read(id: string, ext: RigExt): Promise<ArrayBuffer>;
  remove(id: string): Promise<void>;
  loadIndex(): Promise<RigEntry[]>;
  saveIndex(entries: RigEntry[]): Promise<void>;
}

async function invoke<T>(cmd: string, args?: unknown, options?: { headers: Record<string, string> }): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args as never, options);
}

const parseIndex = (s: string | null): RigEntry[] => {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return (Array.isArray(v?.rigs) ? v.rigs : []).filter(
      (e: RigEntry) => e && /^[0-9a-f]{64}$/.test(e.id) && (e.ext === 'glb' || e.ext === 'fbx') && typeof e.name === 'string',
    ).map((e: RigEntry) => ({ ...e, map: e.map ?? {}, offsets: e.offsets ?? {} }));
  } catch {
    return [];
  }
};
const indexJson = (entries: RigEntry[]) => JSON.stringify({ version: 1, rigs: entries }, null, 1);

export const tauriRigs: RigBackend = {
  write: (id, ext, bytes) => invoke('rigs_write', bytes, { headers: { 'x-id': id, 'x-ext': ext } }),
  importPath: (path, id, ext) => invoke<boolean>('rigs_import_path', { path, id, ext }),
  read: (id, ext) => invoke<ArrayBuffer>('rigs_read', { id, ext }),
  remove: (id) => invoke('rigs_delete', { id }),
  loadIndex: async () => parseIndex(await invoke<string | null>('rigs_index_load')),
  saveIndex: (e) => invoke('rigs_index_save', { json: indexJson(e) }),
};

export function memoryRigs(): RigBackend {
  const files = new Map<string, ArrayBuffer>();
  let index = '';
  return {
    async write(id, ext, bytes) {
      files.set(`${id}.${ext}`, bytes.slice().buffer);
    },
    async read(id, ext) {
      const b = files.get(`${id}.${ext}`);
      if (!b) throw new Error('rig file missing');
      return b.slice(0);
    },
    async remove(id) {
      files.delete(`${id}.glb`);
      files.delete(`${id}.fbx`);
    },
    loadIndex: async () => parseIndex(index || null),
    async saveIndex(e) {
      index = indexJson(e);
    },
  };
}

export const defaultRigs = (): RigBackend => (isTauri ? tauriRigs : memoryRigs());

export const rigExt = (name: string): RigExt | null => {
  const m = /\.(glb|fbx)$/i.exec(name);
  return m ? (m[1].toLowerCase() as RigExt) : null;
};

/** A loaded rig: the scene, the retargeting target, and every bone-like node name (for the map editor). */
export interface LoadedRig {
  entry: RigEntry;
  root: Object3D;
  target: RigTarget;
  /** Names of the nodes a bone can map to, in hierarchy order. */
  nodeNames: string[];
}

/** The map prepareRig takes (rig node name -> VRM bone): the detected one with the entry's corrections. */
export function effectiveMap(entry: RigEntry, detected: Map<string, string>): Map<string, string> {
  const byBone = new Map([...detected].map(([node, bone]) => [bone, node]));
  for (const [bone, node] of Object.entries(entry.map)) {
    if (node) byBone.set(bone, node);
    else byBone.delete(bone);
  }
  return new Map([...byBone].map(([bone, node]) => [node, bone]));
}

export async function loadRig(entry: RigEntry, bytes: ArrayBuffer): Promise<LoadedRig> {
  const file = await parseClipFile(bytes, entry.ext);
  const root = file.root;
  const auto = prepareRig(root);
  const detected = new Map([...auto.nodes].map(([bone, node]) => [node.name, bone]));
  const target = Object.keys(entry.map).length ? prepareRig(root, effectiveMap(entry, detected)) : auto;
  const nodeNames: string[] = [];
  root.traverse((o) => {
    if (o.name && ((o as { isBone?: boolean }).isBone || o.children.length)) nodeNames.push(o.name);
  });
  return { entry, root, target, nodeNames };
}

/** A new entry for imported bytes (the id is the file's SHA-256). */
export async function newRigEntry(name: string, ext: RigExt, bytes: ArrayBuffer): Promise<{ entry: RigEntry; loaded: LoadedRig }> {
  const id = await sha256Hex(bytes);
  const base: RigEntry = { id, ext, name: name.replace(/\.(glb|fbx)$/i, ''), family: 'generic', score: 0, map: {}, offsets: {} };
  const loaded = await loadRig(base, bytes);
  base.family = loaded.target.family;
  base.score = loaded.target.score;
  return { entry: base, loaded };
}

// ---------------------------------------------------------------- offsets

const _e = new Euler();
const offsetQuat = (o: Offset) => new Quaternion().setFromEuler(_e.set((o[0] * Math.PI) / 180, (o[1] * Math.PI) / 180, (o[2] * Math.PI) / 180, 'XYZ'));

/**
 * The clip with each bone's offset applied: D'(t) = D(t) * offset, so the
 * bone sits turned by `offset` at rest and moves as before from there.
 * Children keep their own world motion (they are deltas too), so an offset
 * corrects one bone without dragging the rest of the chain.
 */
export function withOffsets(src: SourceClip, offsets: Record<string, Offset>): SourceClip {
  const entries = Object.entries(offsets).filter(([b, o]) => src.deltas.has(b) && o.some((v) => v !== 0));
  if (!entries.length) return src;
  const deltas = new Map(src.deltas);
  const q = new Quaternion();
  for (const [bone, o] of entries) {
    const off = offsetQuat(o);
    const d = src.deltas.get(bone)!;
    const out = new Float32Array(d.length);
    for (let f = 0; f < src.frames; f++) q.fromArray(d, f * 4).multiply(off).toArray(out, f * 4);
    deltas.set(bone, out);
  }
  return { ...src, deltas };
}

/** The same offset for the other side's bone: mirrored across the YZ plane (x kept, y and z flipped). */
export function mirrorOffset(bone: string, o: Offset): [string, Offset] {
  const other = bone.startsWith('left') ? `right${bone.slice(4)}` : bone.startsWith('right') ? `left${bone.slice(5)}` : bone;
  return [other, [o[0], -o[1], -o[2]]];
}

// ---------------------------------------------------------------- apply & export

export function applyToRig(src: SourceClip, rig: LoadedRig, rootMotion: RigRootMotion = 'inplace'): RigClip {
  return retargetToRig(withOffsets(src, rig.entry.offsets), rig.target, { rootMotion });
}

/** The rig with its animation as GLB. `skeletonOnly` leaves the meshes out (bones and animation). */
export async function exportRigGlb(rig: LoadedRig, clip: RigClip, opts: { name?: string; skeletonOnly?: boolean } = {}): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const anim = toAnimationClip(clip, opts.name ?? clip.name);
  let root = rig.root;
  if (opts.skeletonOnly) root = skeletonOnly(rig.root);
  // Export from the rest pose: put every node back to its rest local first.
  const saved = new Map<Object3D, Quaternion>();
  root.traverse((o) => {
    const src = opts.skeletonOnly ? rig.root.getObjectByName(o.name) : o;
    const rest = src && rig.target.restLocal.get(src);
    if (rest) {
      saved.set(o, o.quaternion.clone());
      o.quaternion.copy(rest);
    }
  });
  try {
    return (await new GLTFExporter().parseAsync(root, { binary: true, animations: [anim] })) as ArrayBuffer;
  } finally {
    for (const [o, q] of saved) o.quaternion.copy(q);
  }
}

/**
 * The rig without its meshes, but still skinned: glTF has no armature without
 * a skin, so Blender, Unity and Unreal would import the bones as plain empties.
 * One skinned mesh stays, with a single invisible triangle bound to the hips.
 */
function skeletonOnly(src: Object3D): Object3D {
  const root = SkeletonUtils.clone(src);
  const meshes: Object3D[] = [];
  root.traverse((o) => {
    if ((o as { isMesh?: boolean }).isMesh) meshes.push(o);
  });
  const keep = meshes.find((m) => (m as SkinnedMesh).isSkinnedMesh) as SkinnedMesh | undefined;
  for (const m of meshes) if (m !== keep) m.removeFromParent();
  if (keep) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], 3));
    g.setAttribute('skinIndex', new Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
    g.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    keep.geometry = g;
    keep.material = new MeshBasicMaterial({ visible: false });
    keep.morphTargetInfluences = undefined;
    keep.morphTargetDictionary = undefined;
  }
  return root;
}

/** Save bytes where the user picks (desktop), or download them (browser). Returns the path, or null. */
export async function saveGlb(name: string, bytes: ArrayBuffer): Promise<string | null> {
  if (isTauri) return invoke<string | null>('mocap_save_glb', new Uint8Array(bytes), { headers: { 'x-name': name } });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return name;
}
