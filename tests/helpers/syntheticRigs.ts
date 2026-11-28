/** Synthetic humanoid rigs for retargeting tests (no binary assets): Mixamo-like and Unreal-like. */
import { Bone, Object3D, Quaternion, Vector3 } from 'three';

// ---------------------------------------------------------------- synthetic rigs

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function randomQuat(r: () => number, maxAngle = Math.PI): Quaternion {
  const axis = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
  return new Quaternion().setFromAxisAngle(axis, (r() * 2 - 1) * maxAngle);
}

export type JointSpec = [name: string, parent: string | null, pos: [number, number, number]];

/**
 * Build a Bone hierarchy whose joints sit at the given positions (Y-up,
 * facing +Z, left = +X), each bone with a random rest orientation when
 * `orient` is set (like rigs exported from DCC tools), all under a
 * container rotated/scaled by `wrap`/`scale`.
 */
export function buildRig(spec: JointSpec[], opts: { orient?: () => Quaternion; wrap?: Quaternion; scale?: number } = {}) {
  const container = new Object3D();
  container.name = 'Armature';
  if (opts.wrap) container.quaternion.copy(opts.wrap);
  if (opts.scale) container.scale.setScalar(opts.scale);
  const bones = new Map<string, Bone>();
  const worldQ = new Map<string, Quaternion>();
  const worldP = new Map<string, Vector3>();
  for (const [name, parent, pos] of spec) {
    const b = new Bone();
    b.name = name;
    const W = opts.orient ? opts.orient() : new Quaternion();
    const P = new Vector3(...pos);
    const pW = parent ? worldQ.get(parent)! : new Quaternion();
    const pP = parent ? worldP.get(parent)! : new Vector3();
    const pInv = pW.clone().invert();
    b.quaternion.copy(pInv.clone().multiply(W));
    b.position.copy(P.clone().sub(pP).applyQuaternion(pInv));
    (parent ? bones.get(parent)! : container).add(b);
    bones.set(name, b);
    worldQ.set(name, W);
    worldP.set(name, P);
  }
  const scene = new Object3D();
  scene.add(container);
  scene.updateMatrixWorld(true);
  return { scene, bones };
}

/** Mixamo-like: T-pose, identity bone orientations, centimetres under a 0.01 scale (FBX style). */
export function mixamoRig() {
  const m = (n: string) => `mixamorig${n}`; // as three's loaders sanitise "mixamorig:Hips"
  const spec: JointSpec[] = [
    [m('Hips'), null, [0, 100, 0]], [m('Spine'), m('Hips'), [0, 110, 0]], [m('Spine1'), m('Spine'), [0, 125, 0]], [m('Spine2'), m('Spine1'), [0, 140, 0]],
    [m('Neck'), m('Spine2'), [0, 155, 0]], [m('Head'), m('Neck'), [0, 165, 0]],
  ];
  for (const [S, x] of [['Left', 1], ['Right', -1]] as const) {
    spec.push(
      [m(`${S}Shoulder`), m('Spine2'), [5 * x, 150, 0]], [m(`${S}Arm`), m(`${S}Shoulder`), [15 * x, 150, 0]],
      [m(`${S}ForeArm`), m(`${S}Arm`), [42 * x, 150, 0]], [m(`${S}Hand`), m(`${S}ForeArm`), [67 * x, 150, 0]],
      [m(`${S}UpLeg`), m('Hips'), [10 * x, 95, 0]], [m(`${S}Leg`), m(`${S}UpLeg`), [10 * x, 52, 0]],
      [m(`${S}Foot`), m(`${S}Leg`), [10 * x, 8, 0]], [m(`${S}ToeBase`), m(`${S}Foot`), [10 * x, 0, 12]],
    );
  }
  return buildRig(spec, { scale: 0.01 });
}

/**
 * Unreal-like (UE5 names): A-pose, arbitrary bone orientations, a twist bone
 * between upper and lower arm, five spine bones, a `root` above the pelvis,
 * and Z-up (Blender-style) facing -Y.
 */
export function unrealRig() {
  const a = Math.SQRT1_2;
  const spec: JointSpec[] = [
    ['root', null, [0, 0, 0]], ['pelvis', 'root', [0, 0.95, 0]], ['spine_01', 'pelvis', [0, 1.0, 0]], ['spine_02', 'spine_01', [0, 1.08, 0.01]],
    ['spine_03', 'spine_02', [0, 1.16, 0]], ['spine_04', 'spine_03', [0, 1.24, 0]], ['spine_05', 'spine_04', [0, 1.32, -0.01]],
    ['neck_01', 'spine_05', [0, 1.42, 0]], ['neck_02', 'neck_01', [0, 1.47, 0]], ['head', 'neck_02', [0, 1.52, 0.01]],
  ];
  for (const [s, x] of [['l', 1], ['r', -1]] as const) {
    const ua = [0.16 * x, 1.38, 0];
    const la = [ua[0] + 0.28 * a * x, ua[1] - 0.28 * a, 0];
    const hd = [la[0] + 0.26 * a * x, la[1] - 0.26 * a, 0.02];
    spec.push(
      [`clavicle_${s}`, 'spine_05', [0.04 * x, 1.38, 0]], [`upperarm_${s}`, `clavicle_${s}`, ua as [number, number, number]],
      [`upperarm_twist_01_${s}`, `upperarm_${s}`, [(ua[0] + la[0]) / 2, (ua[1] + la[1]) / 2, 0]],
      [`lowerarm_${s}`, `upperarm_twist_01_${s}`, la as [number, number, number]], [`hand_${s}`, `lowerarm_${s}`, hd as [number, number, number]],
      [`thigh_${s}`, 'pelvis', [0.1 * x, 0.92, 0]], [`calf_${s}`, `thigh_${s}`, [0.1 * x, 0.5, 0.01]],
      [`foot_${s}`, `calf_${s}`, [0.1 * x, 0.08, 0]], [`ball_${s}`, `foot_${s}`, [0.1 * x, 0, 0.13]],
    );
  }
  const r = rng(7);
  // Y-up -> Z-up, then turn to face -Y.
  const wrap = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2));
  return buildRig(spec, { orient: () => randomQuat(r), wrap });
}

