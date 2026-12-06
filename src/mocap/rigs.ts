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
import { BufferGeometry, Euler, Float32BufferAttribute, MeshBasicMaterial, NumberKeyframeTrack, Quaternion, Skeleton, SkinnedMesh, Uint16BufferAttribute, type Mesh, type Object3D } from 'three';
import { ARKIT_NAMES, arkitIndex } from '../core/blendshapes';

export { arkitIndex };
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
  /** Meshes with ARKit-named shapes, for the face (see arkitMorphs). */
  face: FaceMorphs;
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
  return { entry, root, target, nodeNames, face: arkitMorphs(root) };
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

// ---------------------------------------------------------------- face

/** Per mesh, which of its morph targets each ARKit shape drives. */
export interface FaceMorphs {
  meshes: { mesh: Mesh; pairs: [arkit: number, morph: number][] }[];
  /** How many of the 52 ARKit shapes the rig has (on any mesh). */
  found: number;
}

export function arkitMorphs(root: Object3D): FaceMorphs {
  const meshes: FaceMorphs['meshes'] = [];
  const seen = new Set<number>();
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || !m.morphTargetDictionary || !m.morphTargetInfluences?.length) return;
    const pairs: [number, number][] = [];
    for (const [name, morph] of Object.entries(m.morphTargetDictionary)) {
      const a = arkitIndex(name);
      if (a === undefined) continue;
      pairs.push([a, morph]);
      seen.add(a);
    }
    if (pairs.length) meshes.push({ mesh: m, pairs });
  });
  return { meshes, found: seen.size };
}

/**
 * The baked face (frames × 52 ARKit values) as one weights track per mesh: all
 * of a mesh's morph targets per key, as glTF animates them. Shapes that aren't
 * ARKit keep their current weight.
 */
export function faceTracks(face: FaceMorphs, arkit: Float32Array, fps: number): NumberKeyframeTrack[] {
  const n = ARKIT_NAMES.length;
  const frames = Math.floor(arkit.length / n);
  const times = Float32Array.from({ length: frames }, (_, f) => f / fps);
  return face.meshes.map(({ mesh, pairs }) => {
    const count = mesh.morphTargetInfluences!.length;
    const values = new Float32Array(frames * count);
    for (let f = 0; f < frames; f++) {
      values.set(mesh.morphTargetInfluences!, f * count);
      for (const [a, morph] of pairs) values[f * count + morph] = arkit[f * n + a];
    }
    return new NumberKeyframeTrack(`${mesh.uuid}.morphTargetInfluences`, times, values);
  });
}

// ---------------------------------------------------------------- apply & export

export function applyToRig(src: SourceClip, rig: LoadedRig, rootMotion: RigRootMotion = 'inplace'): RigClip {
  return retargetToRig(withOffsets(src, rig.entry.offsets), rig.target, { rootMotion });
}

/**
 * The rig with its animation as GLB. `skeletonOnly` leaves the meshes out
 * (bones and animation). `face` (frames × 52 ARKit values, at the clip's rate)
 * animates the rig's ARKit-named shapes; it needs the meshes.
 */
export async function exportRigGlb(rig: LoadedRig, clip: RigClip, opts: { name?: string; skeletonOnly?: boolean; face?: Float32Array } = {}): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const anim = toAnimationClip(clip, opts.name ?? clip.name);
  if (opts.face && !opts.skeletonOnly && rig.face.meshes.length) {
    anim.tracks.push(...faceTracks(rig.face, opts.face, clip.fps));
    anim.resetDuration();
  }
  const root = opts.skeletonOnly ? skeletonOnly(rig.root) : rig.root;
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
  const helper = armatureHelper(root, rig, opts.skeletonOnly ?? false);
  try {
    return (await new GLTFExporter().parseAsync(root, { binary: true, animations: [anim] })) as ArrayBuffer;
  } finally {
    helper?.removeFromParent();
    for (const [o, q] of saved) o.quaternion.copy(q);
  }
}

/**
 * The rig's skeleton: every bone, every mapped node and the nodes between
 * them and the root, in scene order.
 */
function skeletonNodes(root: Object3D, rig: LoadedRig, cloned: boolean): Object3D[] {
  const want = new Set<Object3D>();
  for (const n of rig.target.nodes.values()) {
    const o = cloned ? root.getObjectByName(n.name) : n;
    for (let a: Object3D | null | undefined = o; a && a !== root; a = a.parent) want.add(a);
  }
  const out: Object3D[] = [];
  root.traverse((o) => {
    if (o !== root && (want.has(o) || (o as { isBone?: boolean }).isBone)) out.push(o);
  });
  return out;
}

/**
 * glTF only has an armature where a skin lists the joints: a bone no skin uses
 * comes into Blender, Unity or Unreal as a plain empty. When the rig's own
 * skins leave any bone out (a head mesh skinned to the head alone, a rig with
 * no skinned mesh, skeleton only), add one hidden triangle skinned to the
 * whole skeleton, in the rest pose. Returns it so the caller can take it off.
 */
function armatureHelper(root: Object3D, rig: LoadedRig, cloned: boolean): SkinnedMesh | null {
  const joints = skeletonNodes(root, rig, cloned);
  const used = new Set<Object3D>();
  root.traverse((o) => {
    if ((o as SkinnedMesh).isSkinnedMesh) for (const b of (o as SkinnedMesh).skeleton.bones) used.add(b);
  });
  if (!joints.length || joints.every((j) => used.has(j))) return null;
  root.updateMatrixWorld(true);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0.001, 0, 0, 0, 0.001, 0], 3));
  g.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(12).fill(0), 4));
  g.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const mesh = new SkinnedMesh(g, new MeshBasicMaterial({ visible: false }));
  mesh.name = 'Armature';
  root.add(mesh);
  mesh.updateMatrixWorld(true);
  // Skeleton() reads each joint's inverse from its current (rest) world matrix.
  mesh.bind(new Skeleton(joints as never[]), mesh.matrixWorld);
  return mesh;
}

/** The rig without its meshes (the armature comes back through `armatureHelper`). */
function skeletonOnly(src: Object3D): Object3D {
  const root = SkeletonUtils.clone(src);
  const meshes: Object3D[] = [];
  root.traverse((o) => {
    if ((o as { isMesh?: boolean }).isMesh) meshes.push(o);
  });
  for (const m of meshes) m.removeFromParent();
  return root;
}

/** Save without asking (MCP): `<appData>/exports/<name>` on desktop, a download in the browser. Returns the path. */
export async function writeExport(name: string, bytes: ArrayBuffer): Promise<string> {
  if (isTauri) return invoke<string>('mocap_write_export', new Uint8Array(bytes), { headers: { 'x-name': name } });
  return (await saveGlb(name, bytes)) ?? name;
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
