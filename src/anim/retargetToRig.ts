/**
 * Apply a `SourceClip` to an arbitrary imported humanoid skeleton (Mixamo,
 * Unreal Mannequin, Rigify, Daz, Unity, VRM...) in the rig's OWN bone space,
 * so the result can be played on, or exported with, that model unchanged.
 *
 * `bindClip` targets VRM normalized bones, which are identity at a T-pose and
 * hang off a known humanoid hierarchy. An imported rig has neither: its bones
 * carry arbitrary rest orientations, its up axis may be Z, and between mapped
 * bones there are twist bones, extra spine/neck segments and helpers. So
 * per mapped node, in world space:
 *
 *     world(t) = B * D(t) * fix * B^-1 * W_rest
 *
 * with B the rig's canonical basis (canonical -> rig world), D(t) the source's
 * canonical world delta, `fix` the same rest-direction fix as `bindClip`
 * (rig rest dir -> source rest dir, canonical), W_rest the node's rest world
 * rotation. Locals follow from the real hierarchy: parentWorld^-1 * world,
 * where unmapped nodes in between keep their rest local and are composed in.
 */
import { AnimationClip, Matrix4, Object3D, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three';
import { DIR_CHILD, VRM_BONES, VRM_PARENT, mapScore, type RigFamily } from './rigMap';
import { canonicalBasis, findRig, poseToBind, type SourceClip } from './retarget';
import { t } from '../i18n';

/** A rig prepared for retargeting: everything read once from its rest (bind) pose. */
export interface RigTarget {
  root: Object3D;
  family: RigFamily;
  /** Fraction of the core bones mapped (see `RigDetection.score`). */
  score: number;
  /** VRM bone -> rig node. */
  nodes: Map<string, Object3D>;
  /** Every node under (and including) root -> its rest local rotation. */
  restLocal: Map<Object3D, Quaternion>;
  /** VRM bone -> rest world rotation of its node. */
  restWorld: Map<string, Quaternion>;
  /** VRM bone -> rest direction (bone -> child), canonical frame. */
  restDirs: Map<string, Vector3>;
  /** Canonical -> rig world rotation. */
  basis: Quaternion;
  /** Hips above the lowest foot/toe at rest, world units. */
  hipHeight: number;
  /** Hips rest position in its parent's space, and that parent's rest world matrix. */
  hipsRestLocal: Vector3;
  hipsParentWorld: Matrix4;
  /** World rotation of root's parent at rest (identity if root has none). */
  aboveRoot: Quaternion;
}

export type RigRootMotion = 'full' | 'inplace' | 'off';

export interface RetargetToRigOptions {
  /** full: keep the source's travel; inplace: drop start-to-end horizontal drift; off: no hips track. */
  rootMotion?: RigRootMotion;
}

/** Result: per-node local rotations and the hips position, in the rig's own spaces. */
export interface RigClip {
  name: string;
  fps: number;
  frames: number;
  duration: number;
  /** Node name -> frames x (x, y, z, w) local quaternion. */
  rotations: Map<string, Float32Array>;
  /** Hips node position track (its parent's space), or null. */
  hips: { node: string; positions: Float32Array } | null;
}

/**
 * Read a rig's rest pose. Uses the skin's bind pose when there is one (a
 * loaded file is often posed or mid-animation), else the nodes as they are.
 * The scene's transforms are left as they were.
 */
export function prepareRig(root: Object3D, map?: Map<string, string>): RigTarget {
  const { family, nodes } = findRig(root, map);
  if (!nodes.has('hips')) throw new Error(t('motion.err.noHips', { clip: root.name || 'rig' }));
  const score = mapScore(new Map([...nodes].map(([b, n]) => [n.uuid, b])));

  const saved: Array<[Object3D, Vector3, Quaternion, Vector3]> = [];
  root.traverse((o) => saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
  try {
    poseToBind(root, nodes);
    root.updateMatrixWorld(true);
    root.parent?.updateMatrixWorld(true);

    const restLocal = new Map<Object3D, Quaternion>();
    root.traverse((o) => restLocal.set(o, o.quaternion.clone()));
    const restWorld = new Map<string, Quaternion>();
    const restP = new Map<string, Vector3>();
    for (const [b, n] of nodes) {
      restWorld.set(b, n.getWorldQuaternion(new Quaternion()));
      restP.set(b, n.getWorldPosition(new Vector3()));
    }
    const P = (b: string) => restP.get(b);
    const left =
      P('leftUpperArm') && P('rightUpperArm')
        ? P('leftUpperArm')!.clone().sub(P('rightUpperArm')!)
        : P('leftUpperLeg') && P('rightUpperLeg')
          ? P('leftUpperLeg')!.clone().sub(P('rightUpperLeg')!)
          : new Vector3(1, 0, 0);
    const top = P('head') ?? P('neck') ?? P('upperChest') ?? P('chest') ?? P('spine');
    const up = top ? top.clone().sub(P('hips')!) : new Vector3(0, 1, 0);
    const basis = canonicalBasis(left, up);
    const basisInv = basis.clone().invert();
    const toCan = (v: Vector3) => v.clone().applyQuaternion(basisInv);

    const restDirs = new Map<string, Vector3>();
    for (const [b, child] of Object.entries(DIR_CHILD)) {
      const a = P(b);
      const c = P(child);
      if (a && c) {
        const d = toCan(c.clone().sub(a));
        if (d.lengthSq() > 1e-12) restDirs.set(b, d.normalize());
      }
    }
    const hipsC = toCan(P('hips')!);
    const feet = ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'].map(P).filter(Boolean) as Vector3[];
    const floor = feet.length ? Math.min(...feet.map((f) => toCan(f).y)) : hipsC.y - up.length() * 1.6;
    const hipHeight = Math.max(1e-6, hipsC.y - floor);

    const hipsNode = nodes.get('hips')!;
    const hipsParentWorld = hipsNode.parent ? hipsNode.parent.matrixWorld.clone() : new Matrix4();
    const aboveRoot = root.parent ? root.parent.getWorldQuaternion(new Quaternion()) : new Quaternion();
    return {
      root, family, score, nodes, restLocal, restWorld, restDirs, basis, hipHeight,
      hipsRestLocal: hipsNode.position.clone(), hipsParentWorld, aboveRoot,
    };
  } finally {
    for (const [o, p, q, s] of saved) {
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.copy(s);
    }
    root.updateMatrixWorld(true);
  }
}

const SPINE = ['spine', 'chest', 'upperChest'];

/** Retarget a source clip onto a prepared rig. */
export function retargetToRig(src: SourceClip, rig: RigTarget, opts: RetargetToRigOptions = {}): RigClip {
  const F = src.frames;
  const B = rig.basis;
  const Binv = B.clone().invert();

  // Per-bone fix in canonical space, inherited down the humanoid tree where a
  // bone has no direction of its own (head, toes, finger tips), as in bindClip.
  const fix = new Map<string, Quaternion>();
  for (const b of VRM_BONES) {
    const tr = rig.restDirs.get(b);
    const s = src.restDirs.get(b);
    if (tr && s) fix.set(b, new Quaternion().setFromUnitVectors(tr, s));
    else {
      const p = VRM_PARENT[b];
      fix.set(b, p && fix.has(p) ? fix.get(p)!.clone() : new Quaternion());
    }
  }

  // Spine bones the rig lacks fold into the rig bone below them, so the neck
  // and shoulders still end up where the source has them.
  const spineSource = (b: string): string => {
    let use = b;
    for (let i = SPINE.indexOf(b) + 1; i > 0 && i < SPINE.length && !rig.nodes.has(SPINE[i]); i++) if (src.deltas.has(SPINE[i])) use = SPINE[i];
    return use;
  };

  // Driven nodes: world(t) = B * D(t) * post, post = fix * B^-1 * W_rest.
  const driven = new Map<Object3D, { delta: Float32Array; post: Quaternion }>();
  for (const [b, node] of rig.nodes) {
    const delta = src.deltas.get(SPINE.includes(b) ? spineSource(b) : b);
    if (!delta) continue; // source lacks it: the node keeps its rest local
    const post = fix.get(b)!.clone().multiply(Binv).multiply(rig.restWorld.get(b)!);
    driven.set(node, { delta, post });
  }

  // Each frame's world rotations, lazily, walking up through undriven nodes.
  const world = new Map<Object3D, Quaternion>();
  const pool: Quaternion[] = [];
  let used = 0;
  const take = () => (pool[used] ??= new Quaternion(), pool[used++]);
  const worldOf = (o: Object3D | null, f: number): Quaternion => {
    if (!o || !rig.restLocal.has(o)) return rig.aboveRoot;
    const cached = world.get(o);
    if (cached) return cached;
    const d = driven.get(o);
    const q = take();
    if (d) q.copy(B).multiply(_d.fromArray(d.delta, f * 4)).multiply(d.post);
    else q.copy(worldOf(o.parent, f)).multiply(rig.restLocal.get(o)!);
    world.set(o, q);
    return q;
  };

  const rotations = new Map<string, Float32Array>();
  const outs = [...driven.keys()].map((n) => {
    const arr = new Float32Array(F * 4);
    rotations.set(n.name, arr);
    return { node: n, arr, prev: null as Quaternion | null };
  });
  const q = new Quaternion();
  const pinv = new Quaternion();
  for (let f = 0; f < F; f++) {
    world.clear();
    used = 0;
    for (const o of outs) {
      q.copy(pinv.copy(worldOf(o.node.parent, f)).invert()).multiply(worldOf(o.node, f)).normalize();
      if (o.prev && o.prev.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      o.prev = (o.prev ?? new Quaternion()).copy(q);
      q.toArray(o.arr, f * 4);
    }
  }

  // Hips: canonical offset in source hip heights -> rig world -> hips' parent space.
  let hips: RigClip['hips'] = null;
  const mode = opts.rootMotion ?? 'full';
  const hipsNode = rig.nodes.get('hips')!;
  if (src.hips && mode !== 'off') {
    const positions = new Float32Array(F * 3);
    const h = rig.hipHeight;
    const s = src.hips;
    const x0 = s[0], z0 = s[2], x1 = s[(F - 1) * 3], z1 = s[(F - 1) * 3 + 2];
    const parentInv = rig.hipsParentWorld.clone().invert();
    const restW = rig.hipsRestLocal.clone().applyMatrix4(rig.hipsParentWorld);
    const v = new Vector3();
    for (let f = 0; f < F; f++) {
      const a = F > 1 ? f / (F - 1) : 0;
      const dx = mode === 'inplace' ? x0 + (x1 - x0) * a : 0;
      const dz = mode === 'inplace' ? z0 + (z1 - z0) * a : 0;
      v.set(s[f * 3] - dx, s[f * 3 + 1], s[f * 3 + 2] - dz).multiplyScalar(h).applyQuaternion(B).add(restW).applyMatrix4(parentInv);
      v.toArray(positions, f * 3);
    }
    hips = { node: hipsNode.name, positions };
  }
  return { name: src.name, fps: src.fps, frames: F, duration: (F - 1) / src.fps, rotations, hips };
}
const _d = new Quaternion();

/**
 * A three AnimationClip for the rig: `<node>.quaternion` tracks and the hips
 * `<node>.position`. Node names must be binding-safe (no `.`, `:`, `/`, `[`),
 * which three's GLTF and FBX loaders already guarantee.
 */
export function toAnimationClip(result: RigClip, name = result.name, fps = result.fps): AnimationClip {
  const times = new Float32Array(result.frames);
  for (let f = 0; f < result.frames; f++) times[f] = f / fps;
  const tracks: Array<QuaternionKeyframeTrack | VectorKeyframeTrack> = [];
  for (const [node, arr] of result.rotations) tracks.push(new QuaternionKeyframeTrack(`${node}.quaternion`, times, arr));
  if (result.hips) tracks.push(new VectorKeyframeTrack(`${result.hips.node}.position`, times, result.hips.positions));
  return new AnimationClip(name, (result.frames - 1) / fps, tracks);
}
