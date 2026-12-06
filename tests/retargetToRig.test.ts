import { describe, expect, it } from 'vitest';
import { mixamoRig, randomQuat, rng, unrealRig } from './helpers/syntheticRigs';
import { AnimationClip, AnimationMixer, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Object3D, Quaternion, QuaternionKeyframeTrack, Skeleton, SkinnedMesh, Uint16BufferAttribute, Vector3, VectorKeyframeTrack, type Bone } from 'three';
import { DIR_CHILD, detectRig } from '../src/anim/rigMap';
import { extractSourceClip } from '../src/anim/retarget';
import { prepareRig, retargetToRig, toAnimationClip, type RigTarget } from '../src/anim/retargetToRig';

// ---------------------------------------------------------------- detection

const sides = (f: (s: 'l' | 'r', S: 'L' | 'R', M: 'Left' | 'Right') => string[]) => [...f('l', 'L', 'Left'), ...f('r', 'R', 'Right')];

const UE5 = [
  'root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'spine_05', 'neck_01', 'neck_02', 'head',
  ...sides((s) => [`clavicle_${s}`, `upperarm_${s}`, `upperarm_twist_01_${s}`, `lowerarm_${s}`, `lowerarm_twist_01_${s}`, `hand_${s}`, `index_metacarpal_${s}`, `index_01_${s}`, `thumb_01_${s}`,
    `thigh_${s}`, `thigh_twist_01_${s}`, `calf_${s}`, `foot_${s}`, `ball_${s}`]),
  'ik_foot_root', 'ik_hand_root',
];
const UE4 = [
  'root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head',
  ...sides((s) => [`clavicle_${s}`, `upperarm_${s}`, `upperarm_twist_01_${s}`, `lowerarm_${s}`, `hand_${s}`, `index_01_${s}`, `thigh_${s}`, `calf_${s}`, `foot_${s}`, `ball_${s}`]),
  'ik_foot_root', 'ik_hand_gun',
];
// A generated Rigify rig as three's GLTFLoader names it (dots dropped), with ORG- and control twins.
const RIGIFY = [
  'root', 'torso', 'hips', 'chest', 'DEF-spine', 'DEF-spine001', 'DEF-spine002', 'DEF-spine003', 'DEF-spine004', 'DEF-spine005', 'DEF-spine006',
  'ORG-spine', 'ORG-spine001', 'ORG-spine006',
  ...sides((_s, S) => [`shoulder${S}`, `ORG-upper_arm${S}`, `DEF-shoulder${S}`, `DEF-upper_arm${S}`, `DEF-upper_arm${S}001`, `DEF-forearm${S}`, `DEF-forearm${S}001`, `DEF-hand${S}`,
    `DEF-thigh${S}`, `DEF-thigh${S}001`, `DEF-shin${S}`, `DEF-shin${S}001`, `DEF-foot${S}`, `DEF-toe${S}`, `DEF-thumb01${S}`, `DEF-f_index01${S}`, `upper_arm_fk${S}`, `hand_ik${S}`]),
];
const RIGIFY_META = ['spine', 'spine.001', 'spine.002', 'spine.003', 'spine.004', 'spine.005', 'spine.006',
  ...sides((_s, S) => [`shoulder.${S}`, `upper_arm.${S}`, `forearm.${S}`, `hand.${S}`, `thigh.${S}`, `shin.${S}`, `foot.${S}`, `toe.${S}`, `f_pinky.03.${S}`])];
const G8 = ['Genesis8Female', 'hip', 'pelvis', 'abdomenLower', 'abdomenUpper', 'chestLower', 'chestUpper', 'neckLower', 'neckUpper', 'head',
  ...sides((s) => [`${s}Collar`, `${s}ShldrBend`, `${s}ShldrTwist`, `${s}ForearmBend`, `${s}ForearmTwist`, `${s}Hand`, `${s}Thumb1`, `${s}Mid3`, `${s}Carpal1`,
    `${s}ThighBend`, `${s}ThighTwist`, `${s}Shin`, `${s}Foot`, `${s}Metatarsals`, `${s}Toe`])];
const G9 = ['Genesis9', 'hip', 'pelvis', 'spine1', 'spine2', 'spine3', 'spine4', 'neck1', 'neck2', 'head',
  ...sides((s) => [`${s}_shoulder`, `${s}_upperarm`, `${s}_upperarmtwist1`, `${s}_forearm`, `${s}_forearmtwist1`, `${s}_hand`, `${s}_thumb1`, `${s}_pinky2`,
    `${s}_thigh`, `${s}_thightwist1`, `${s}_shin`, `${s}_foot`, `${s}_metatarsals`, `${s}_toes`])];
const UNITY = ['Armature', 'Hips', 'Spine', 'Chest', 'UpperChest', 'Neck', 'Head',
  ...sides((_s, _S, M) => [`${M}Shoulder`, `${M}UpperArm`, `${M}LowerArm`, `${M}Hand`, `${M}UpperLeg`, `${M}LowerLeg`, `${M}Foot`, `${M}Toes`])];
const UNITY_MIXAMO_STYLE = ['Hips', 'Spine', 'Spine1', 'Neck', 'Head',
  ...sides((_s, _S, M) => [`${M}Arm`, `${M}ForeArm`, `${M}Hand`, `${M}UpLeg`, `${M}Leg`, `${M}Foot`])];
const BLENDER = ['Armature', 'Hips', 'Spine', 'Chest', 'Neck', 'Head',
  ...sides((_s, S) => [`Shoulder.${S}`, `UpperArm.${S}`, `LowerArm.${S}`, `Hand.${S}`, `UpperLeg.${S}`, `LowerLeg.${S}`, `Foot.${S}`])];
const BLENDER_LOWER = ['root', 'hips', 'spine', 'chest', 'neck', 'head',
  ...sides((_s, S) => [`upper_arm.${S}`, `forearm.${S}`, `hand.${S}`, `thigh.${S}`, `shin.${S}`, `foot.${S}`])];

describe('rig detection (imported rigs)', () => {
  it('Unreal UE5 Manny: spreads chest/upperChest up the five spine bones', () => {
    const d = detectRig(UE5);
    expect(d.family).toBe('unreal');
    expect(d.score).toBe(1);
    expect(d.map.get('spine_01')).toBe('spine');
    expect(d.map.get('spine_03')).toBe('chest');
    expect(d.map.get('spine_05')).toBe('upperChest');
    expect(d.map.has('spine_02')).toBe(false);
    expect(d.map.has('spine_04')).toBe(false);
    expect(d.map.has('upperarm_twist_01_l')).toBe(false);
    expect(d.map.get('index_01_l')).toBe('leftIndexProximal');
    expect(d.map.get('thumb_01_r')).toBe('rightThumbMetacarpal');
    expect(d.map.get('ball_r')).toBe('rightToes');
  });

  it('Unreal UE4 Mannequin', () => {
    const d = detectRig(UE4);
    expect(d.family).toBe('unreal');
    expect(d.score).toBe(1);
    expect(d.map.get('spine_02')).toBe('chest');
    expect(d.map.get('spine_03')).toBe('upperChest');
  });

  it('Rigify generated rig: DEF- bones win over ORG- and controls', () => {
    const d = detectRig(RIGIFY);
    expect(d.family).toBe('rigify');
    expect(d.score).toBe(1);
    expect(d.map.get('DEF-spine')).toBe('hips');
    expect(d.map.get('DEF-spine001')).toBe('spine');
    expect(d.map.get('DEF-spine004')).toBe('neck');
    expect(d.map.get('DEF-spine006')).toBe('head');
    expect(d.map.get('DEF-upper_armL')).toBe('leftUpperArm');
    expect(d.map.get('DEF-shoulderR')).toBe('rightShoulder');
    expect(d.map.get('DEF-thumb01L')).toBe('leftThumbMetacarpal');
    for (const n of ['ORG-spine', 'ORG-upper_armL', 'shoulderL', 'DEF-upper_armL001', 'DEF-spine005', 'hips', 'chest']) expect(d.map.has(n)).toBe(false);
  });

  it('Rigify metarig (bare names)', () => {
    const d = detectRig(RIGIFY_META);
    expect(d.family).toBe('rigify');
    expect(d.score).toBe(1);
    expect(d.map.get('spine')).toBe('hips');
    expect(d.map.get('shin.R')).toBe('rightLowerLeg');
    expect(d.map.get('f_pinky.03.L')).toBe('leftLittleDistal');
  });

  it('Daz Genesis 8: Bend bones mapped, Twist and pelvis left as intermediates', () => {
    const d = detectRig(G8);
    expect(d.family).toBe('daz');
    expect(d.score).toBe(1);
    expect(d.map.get('hip')).toBe('hips');
    expect(d.map.get('abdomenLower')).toBe('spine');
    expect(d.map.get('chestUpper')).toBe('upperChest');
    expect(d.map.get('lShldrBend')).toBe('leftUpperArm');
    expect(d.map.get('rForearmBend')).toBe('rightLowerArm');
    expect(d.map.get('lThighBend')).toBe('leftUpperLeg');
    expect(d.map.get('lMid3')).toBe('leftMiddleDistal');
    for (const n of ['pelvis', 'lShldrTwist', 'lThighTwist', 'abdomenUpper', 'lMetatarsals']) expect(d.map.has(n)).toBe(false);
  });

  it('Daz Genesis 9', () => {
    const d = detectRig(G9);
    expect(d.family).toBe('daz');
    expect(d.score).toBe(1);
    expect(d.map.get('spine1')).toBe('spine');
    expect(d.map.get('l_upperarm')).toBe('leftUpperArm');
    expect(d.map.get('r_forearm')).toBe('rightLowerArm');
    expect(d.map.get('l_toes')).toBe('leftToes');
    expect(d.map.get('r_pinky2')).toBe('rightLittleIntermediate');
    expect(d.map.has('l_upperarmtwist1')).toBe(false);
  });

  it('Unity and Blender generic humanoids', () => {
    // Unity's humanoid names are VRM's own, and namespace-less Mixamo names are
    // Mixamo's: those tables map identically (or more), so they claim them.
    for (const [names, family] of [[UNITY, 'vrm'], [UNITY_MIXAMO_STYLE, 'mixamo'], [BLENDER, 'generic'], [BLENDER_LOWER, 'generic']] as const) {
      const d = detectRig(names);
      expect(d.family, names.join(',')).toBe(family);
      expect(d.score).toBe(1);
    }
    expect(detectRig(BLENDER).map.get('UpperArm.L')).toBe('leftUpperArm');
    expect(detectRig(BLENDER_LOWER).map.get('shin.R')).toBe('rightLowerLeg');
    expect(detectRig(UNITY_MIXAMO_STYLE).map.get('LeftUpLeg')).toBe('leftUpperLeg');
  });

  it('a weak match scores low', () => {
    const d = detectRig(['Bone', 'Bone.001', 'Hips', 'Head', 'arm_l', 'Spine']);
    expect(d.score).toBeLessThan(0.5);
  });
});

const KEY_TIMES = [0, 0.5, 1];
/** A clip rotating every mapped bone (local, about random axes) and moving the hips. */
function authorClip(rig: RigTarget, hipsOffsets: Array<[number, number, number]>, seed: number): AnimationClip {
  const r = rng(seed);
  const tracks = [];
  for (const node of rig.nodes.values()) {
    const rest = node.quaternion.clone();
    const values: number[] = [];
    for (let i = 0; i < KEY_TIMES.length; i++) values.push(...rest.clone().multiply(randomQuat(r, 0.7)).toArray());
    tracks.push(new QuaternionKeyframeTrack(`${node.name}.quaternion`, KEY_TIMES, values));
  }
  const hips = rig.nodes.get('hips')!;
  const pv: number[] = [];
  for (const o of hipsOffsets) pv.push(...hips.position.clone().add(new Vector3(...o)).toArray());
  tracks.push(new VectorKeyframeTrack(`${hips.name}.position`, KEY_TIMES, pv));
  return new AnimationClip('authored', 1, tracks);
}

/** Pose the scene with a clip at time t (from the rest transforms) and read world positions per VRM bone. */
function poseAt(scene: Object3D, rig: RigTarget, clip: AnimationClip, t: number): Map<string, Vector3> {
  const saved: Array<[Object3D, Vector3, Quaternion]> = [];
  scene.traverse((o) => saved.push([o, o.position.clone(), o.quaternion.clone()]));
  const mixer = new AnimationMixer(scene);
  mixer.clipAction(clip).play();
  mixer.setTime(t);
  scene.updateMatrixWorld(true);
  const out = new Map<string, Vector3>();
  for (const [b, n] of rig.nodes) out.set(b, n.getWorldPosition(new Vector3()));
  mixer.stopAllAction();
  mixer.uncacheRoot(scene);
  for (const [o, p, q] of saved) {
    o.position.copy(p);
    o.quaternion.copy(q);
  }
  scene.updateMatrixWorld(true);
  return out;
}

/** VRM bone -> unit direction bone -> child, rotated into the rig's canonical frame. */
function dirs(pos: Map<string, Vector3>, rig: RigTarget): Map<string, Vector3> {
  const binv = rig.basis.clone().invert();
  const out = new Map<string, Vector3>();
  for (const [b, c] of Object.entries(DIR_CHILD)) {
    const a = pos.get(b);
    const d = pos.get(c);
    if (a && d) out.set(b, d.clone().sub(a).applyQuaternion(binv).normalize());
  }
  return out;
}
const deg = (a: Vector3, b: Vector3) => (a.angleTo(b) * 180) / Math.PI;
const SAMPLE_TIMES = [0, 0.3, 0.5, 0.8, 1]; // whole frames at 30 fps

const HIPS_OFFSETS: Array<[number, number, number]> = [[0, 0, 0], [0.05, -0.1, 0.2], [0.1, 0.02, 0.4]];

describe('retargetToRig', () => {
  for (const [label, make, hipsScale] of [
    ['Mixamo-like (T-pose, cm under 0.01 scale)', mixamoRig, 100],
    ['Unreal-like (A-pose, random bone axes, twist bone, Z-up)', unrealRig, 1],
  ] as const) {
    it(`round-trips a clip onto the same rig: ${label}`, () => {
      const { scene, bones } = make();
      const root = scene.children[0];
      const rig = prepareRig(root);
      expect(rig.score).toBe(1);
      const restBefore = [...bones.values()].map((b) => b.quaternion.clone());

      const clip = authorClip(rig, HIPS_OFFSETS.map((o) => o.map((v) => v * hipsScale) as [number, number, number]), 11);
      const src = extractSourceClip(scene, clip);
      const res = retargetToRig(src, rig);
      // Only mapped nodes get tracks; twist and extra spine bones keep their rest.
      for (const n of res.rotations.keys()) expect([...rig.nodes.values()].some((x) => x.name === n)).toBe(true);
      const out = toAnimationClip(res, 'retargeted', src.fps);
      expect(out.tracks.some((t) => t.name === `${rig.nodes.get('hips')!.name}.position`)).toBe(true);

      for (const t of SAMPLE_TIMES) {
        const a = poseAt(scene, rig, clip, t);
        const b = poseAt(scene, rig, out, t);
        const da = dirs(a, rig);
        const db = dirs(b, rig);
        expect(da.size).toBeGreaterThan(10);
        for (const [bone, d] of da) expect(deg(d, db.get(bone)!), `${bone} @${t}`).toBeLessThan(1);
        expect(a.get('hips')!.distanceTo(b.get('hips')!)).toBeLessThan(1e-3);
      }
      // Neither preparing nor extracting moved the rig.
      [...bones.values()].forEach((b, i) => expect(b.quaternion.angleTo(restBefore[i])).toBeLessThan(1e-6));
    });
  }

  it('maps a Mixamo-like clip onto an Unreal-like rig with the same canonical limb directions', () => {
    const mx = mixamoRig();
    const ue = unrealRig();
    const mrig = prepareRig(mx.scene.children[0]);
    const urig = prepareRig(ue.scene.children[0]);
    expect(urig.family).toBe('unreal');
    expect(mrig.family).toBe('mixamo');

    const clip = authorClip(mrig, HIPS_OFFSETS.map((o) => o.map((v) => v * 100) as [number, number, number]), 23);
    const src = extractSourceClip(mx.scene, clip);
    const out = toAnimationClip(retargetToRig(src, urig), 'onUnreal', src.fps);

    const LIMBS = ['leftUpperArm', 'leftLowerArm', 'rightUpperArm', 'rightLowerArm', 'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot', 'spine', 'neck'];
    const mRest = mx.scene.children[0].children[0].getWorldPosition(new Vector3());
    const uRest = urig.nodes.get('hips')!.getWorldPosition(new Vector3());
    for (const t of SAMPLE_TIMES) {
      const a = poseAt(mx.scene, mrig, clip, t);
      const b = poseAt(ue.scene, urig, out, t);
      const da = dirs(a, mrig);
      const db = dirs(b, urig);
      for (const bone of LIMBS) expect(deg(da.get(bone)!, db.get(bone)!), `${bone} @${t}`).toBeLessThan(2);
      // Hips travel in hip heights, in canonical space, matches too.
      const ha = a.get('hips')!.sub(mRest).applyQuaternion(mrig.basis.clone().invert()).divideScalar(mrig.hipHeight);
      const hb = b.get('hips')!.sub(uRest).applyQuaternion(urig.basis.clone().invert()).divideScalar(urig.hipHeight);
      expect(ha.distanceTo(hb)).toBeLessThan(1e-3);
    }
  });

  it('inplace root motion drops the travel; off drops the hips track', () => {
    const { scene } = mixamoRig();
    const rig = prepareRig(scene.children[0]);
    const clip = authorClip(rig, HIPS_OFFSETS.map((o) => o.map((v) => v * 100) as [number, number, number]), 5);
    const src = extractSourceClip(scene, clip);
    const inplace = retargetToRig(src, rig, { rootMotion: 'inplace' }).hips!.positions;
    const last = (src.frames - 1) * 3;
    // Rest local x/z at start and end alike (the hips' parent here is unrotated, unscaled).
    expect(inplace[last] - inplace[0]).toBeCloseTo(0, 4);
    expect(inplace[last + 2] - inplace[2]).toBeCloseTo(0, 4);
    expect(retargetToRig(src, rig, { rootMotion: 'off' }).hips).toBeNull();
  });
});

describe('rest pose of skinned rigs', () => {
  /**
   * The rest pose comes from the skin's bind matrices. A bone whose parent is
   * not a joint of that skin (here the head when only the head is skinned, or
   * `root` under the rotated `Armature` node) must still land where it was
   * bound, not with its world matrix taken as its local one.
   */
  function skinned(joints: (bones: Map<string, Bone>) => Bone[], perturb: boolean) {
    const { scene, bones } = unrealRig();
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute([0, 1.5, 0, 0.1, 1.5, 0, 0, 1.6, 0], 3));
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(12).fill(0), 4));
    geo.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    const mesh = new SkinnedMesh(geo, new MeshBasicMaterial());
    mesh.bind(new Skeleton(joints(bones)));
    scene.add(mesh);
    // Move the joints off their rest pose, as a file saved mid-animation would be.
    const r = rng(3);
    if (perturb) for (const b of bones.values()) b.quaternion.multiply(randomQuat(r, 0.6));
    scene.updateMatrixWorld(true);
    return scene;
  }

  const ref = prepareRig(unrealRig().scene);
  for (const [label, joints, perturb] of [
    // Saved at rest: the head's bind must not move it (and see mocapFace.test.ts,
    // where the same rig comes back from a GLB with its neck no longer a Bone).
    ['only the head skinned', (b: Map<string, Bone>) => [b.get('head')!], false],
    ['every bone skinned, under a rotated Armature node', (b: Map<string, Bone>) => [...b.values()], true],
  ] as const) {
    it(`finds the bind pose with ${label}`, () => {
      const tgt = prepareRig(skinned(joints, perturb));
      for (const bone of ['hips', 'spine', 'neck', 'leftUpperLeg', 'leftLowerArm']) {
        expect(tgt.restDirs.get(bone)!.angleTo(ref.restDirs.get(bone)!)).toBeLessThan(1e-3);
      }
      expect(tgt.basis.angleTo(ref.basis)).toBeLessThan(1e-3);
    });
  }
});
