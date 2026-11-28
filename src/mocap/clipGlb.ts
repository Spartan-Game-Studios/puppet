/**
 * A baked take as a GLB on VPuppet's own skeleton: one node per VRM humanoid
 * bone, named as VRM names them (hips, leftUpperArm...), identity rest
 * rotations (the T-pose), rest offsets from the model it was baked on, +Y up,
 * facing +Z. The clip importer recognises it as the `vrm` rig family, so
 * SAVE AS CLIP is: this file -> ClipLibrary.importFile. Blender, Godot and
 * Unity open it as an armature-less animated hierarchy.
 */
import { AnimationClip, Bone, Group, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import { VRM_BONES, VRM_PARENT } from '../anim/rigMap';
import { toVrmDir } from '../anim/retarget';
import type { Avatar } from '../scene/avatar';
import type { BakedTake } from './bake';

/** The skeleton and its animation, before writing. */
export function bakedToScene(baked: BakedTake, avatar: Avatar): { root: Group; clip: AnimationClip } {
  const vrm0 = avatar.isVrm0;
  const root = new Group();
  root.name = 'VPuppet';
  const nodes = new Map<string, Bone>();
  const has = (b: string) => baked.clip.deltas.has(b) && !!avatar.bone(b);
  const parentOf = (b: string) => {
    let p = VRM_PARENT[b];
    while (p && !has(p)) p = VRM_PARENT[p];
    return p ?? null;
  };
  for (const b of VRM_BONES.filter(has)) {
    const n = new Bone();
    n.name = b;
    // Normalized bones are identity at rest: their rest offset is the local position (solver space).
    n.position.copy(toVrmDir(avatar.bone(b)!.position.clone(), vrm0));
    if (b === 'hips') n.position.copy(restHips(avatar));
    (nodes.get(parentOf(b) ?? '') ?? root).add(n);
    nodes.set(b, n);
  }

  const F = baked.frames;
  const times = Float32Array.from({ length: F }, (_, f) => f / baked.fps);
  const tracks = [];
  const w = new Quaternion();
  const pw = new Quaternion();
  for (const [b, n] of nodes) {
    const d = baked.clip.deltas.get(b)!;
    const p = parentOf(b);
    const pd = p ? baked.clip.deltas.get(p)! : null;
    const out = new Float32Array(F * 4);
    let prev: Quaternion | null = null;
    for (let f = 0; f < F; f++) {
      w.fromArray(d, f * 4);
      if (pd) w.premultiply(pw.fromArray(pd, f * 4).invert());
      w.normalize();
      if (prev && prev.dot(w) < 0) w.set(-w.x, -w.y, -w.z, -w.w);
      prev = (prev ?? new Quaternion()).copy(w);
      w.toArray(out, f * 4);
    }
    tracks.push(new QuaternionKeyframeTrack(`${n.name}.quaternion`, times, out));
  }
  const hips = nodes.get('hips');
  if (hips && baked.clip.hips) {
    const h = new Float32Array(F * 3);
    const height = hips.position.y || 1;
    for (let f = 0; f < F; f++) {
      h[f * 3] = hips.position.x + baked.clip.hips[f * 3] * height;
      h[f * 3 + 1] = hips.position.y + baked.clip.hips[f * 3 + 1] * height;
      h[f * 3 + 2] = hips.position.z + baked.clip.hips[f * 3 + 2] * height;
    }
    tracks.push(new VectorKeyframeTrack('hips.position', times, h));
  }
  return { root, clip: new AnimationClip(baked.clip.name, (F - 1) / baked.fps, tracks) };
}

/** Hips rest position above the floor (solver space), so the file stands on y = 0. */
function restHips(avatar: Avatar): Vector3 {
  const root = avatar.vrm.scene;
  const sum = (b: string) => {
    const v = new Vector3();
    for (let n = avatar.bone(b) ?? null; n && n !== root; n = n.parent) v.add(n.position);
    return v;
  };
  const hips = toVrmDir(sum('hips'), avatar.isVrm0);
  const feet = ['leftFoot', 'rightFoot'].filter((b) => avatar.bone(b)).map((b) => sum(b).y);
  if (feet.length) hips.y -= Math.min(...feet) - 0.04;
  return hips;
}

/** Write the GLB (binary glTF). */
export async function bakedToGlb(baked: BakedTake, avatar: Avatar): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const { root, clip } = bakedToScene(baked, avatar);
  const out = await new GLTFExporter().parseAsync(root, { binary: true, animations: [clip] });
  return out as ArrayBuffer;
}
