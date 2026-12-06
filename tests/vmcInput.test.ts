import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { buildPerfectSyncMap } from '../src/core/blendshapes';
import { DEFAULT_SOURCES, fromUnityRotation, mapBlends, mirrorBoneName, regionOf, splitBlends, STALE_MS, VmcInput, vrmBoneName, type RegionSources, type VmcInFrame } from '../src/vmc/vmcInput';
import { toUnity, unityBoneName } from '../src/vmc/vmcFrame';

const frame = (bones: VmcInFrame['bones'], blends: VmcInFrame['blends'] = {}): VmcInFrame => ({ seq: 1, bones, root: null, blends, t: 0, loaded: 1, tracking: 1 });
const avatar = (names: string[], bones = ['hips', 'spine', 'chest', 'head', 'neck', 'leftUpperLeg', 'leftLowerLeg', 'leftUpperArm', 'leftIndexProximal', 'leftThumbMetacarpal']) => ({
  expressionNames: names,
  perfectSync: buildPerfectSyncMap(names),
  hasBone: (b: string) => bones.includes(b),
});

describe('VMC input', () => {
  it('maps Unity bone names back, thumbs included (inverse of the output)', () => {
    for (const b of ['hips', 'leftUpperLeg', 'rightToes', 'upperChest', 'leftThumbMetacarpal', 'leftThumbProximal', 'rightThumbDistal', 'leftIndexIntermediate']) {
      expect(vrmBoneName(unityBoneName(b))).toBe(b);
    }
  });

  it('converts rotations back from Unity (round trip with the output)', () => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0.3, 0.8, -0.5).normalize(), 0.9);
    const t = toUnity(new Vector3(0.1, 1, 0), q);
    const back = fromUnityRotation(t);
    expect(back.angleTo(q)).toBeLessThan(1e-6);
  });

  it('sorts bones into regions', () => {
    expect(regionOf('leftUpperLeg')).toBe('legs');
    expect(regionOf('hips')).toBe('torso');
    expect(regionOf('neck')).toBe('head');
    expect(regionOf('rightHand')).toBe('arms');
    expect(regionOf('rightLittleDistal')).toBe('fingers');
    expect(regionOf('leftThumbMetacarpal')).toBe('fingers');
    expect(regionOf('leftEye')).toBeNull();
  });

  it('applies only the regions set to VMC, and only bones the avatar has', () => {
    const v = new VmcInput();
    v.set(frame({ Hips: [0, 1, 0, 0, 0, 0, 1], LeftUpperLeg: [0, 0, 0, 0.5, 0, 0, 0.866], LeftUpperArm: [0, 0, 0, 0, 0, 0, 1], Head: [0, 0, 0, 0, 0, 0, 1], RightFoot: [0, 0, 0, 0, 0, 0, 1] }), 0);
    const p = v.pose(DEFAULT_SOURCES, avatar([]), 10)!;
    expect([...p.bones.keys()].sort()).toEqual(['hips', 'leftUpperLeg']); // arms/head are webcam; no rightFoot on this avatar
    const all = v.pose({ face: 'vmc', head: 'vmc', torso: 'vmc', arms: 'vmc', fingers: 'vmc', legs: 'vmc' }, avatar([]), 10)!;
    expect([...all.bones.keys()].sort()).toEqual(['head', 'hips', 'leftUpperArm', 'leftUpperLeg']);
  });

  it('goes stale', () => {
    const v = new VmcInput();
    v.set(frame({ Hips: [0, 1, 0, 0, 0, 0, 1] }), 0);
    expect(v.pose(DEFAULT_SOURCES, avatar([]), STALE_MS - 1)).not.toBeNull();
    expect(v.pose(DEFAULT_SOURCES, avatar([]), STALE_MS + 1)).toBeNull();
  });

  it('maps blend names: ARKit, VRM 0.x clips and the model’s own', () => {
    const names = ['EyeBlinkLeft', 'jawOpen', 'aa', 'happy', 'Custom_Wink'];
    const m = mapBlends({ eyeBlinkLeft: 0.5, JawOpen: 2, A: 0.3, Joy: 1, custom_wink: 0.4, unknown: 1, eyeBlinkRight: 0.2 }, names, buildPerfectSyncMap(names));
    expect(Object.fromEntries(m)).toEqual({ EyeBlinkLeft: 0.5, jawOpen: 1, aa: 0.3, happy: 1, Custom_Wink: 0.4 });
  });

  it('drives the face only when the face region is VMC', () => {
    const v = new VmcInput();
    v.set(frame({}, { jawOpen: 0.7 }), 0);
    expect(v.pose(DEFAULT_SOURCES, avatar(['jawOpen']), 1)).toBeNull();
    const p = v.pose({ ...DEFAULT_SOURCES, face: 'vmc' }, avatar(['jawOpen']), 1)!;
    expect(p.face!.values.jawOpen).toBe(0.7);
    expect(p.expressions).toBeNull();
  });

  const PHONE: RegionSources = { face: 'vmc', head: 'vmc', torso: 'webcam', arms: 'webcam', fingers: 'webcam', legs: 'webcam' };

  it('turns ARKit blends into a face (any model), with gaze from eyeLook', () => {
    const v = new VmcInput();
    // A preset-only model: no ARKit expressions of its own.
    v.set(frame({}, { eyeBlinkLeft: 0.9, mouthSmileLeft: 0.4, eyeLookOutLeft: 1, eyeLookInRight: 1, Joy: 0.5 }), 0);
    const p = v.pose(PHONE, avatar(['blink', 'happy']), 1)!;
    expect(p.face!.values).toMatchObject({ eyeBlinkLeft: 0.9, mouthSmileLeft: 0.4 });
    expect(p.face!.gaze.yaw).toBeGreaterThan(20); // toward the user's left
    expect(Object.fromEntries(p.expressions!)).toEqual({ happy: 0.5 }); // the VRM 0.x clip still maps by name
  });

  it('mirrors like the webcam when MIRROR is on: left/right swap, rotations reflect', () => {
    const turnLeft = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.4); // to the avatar's left (+X)
    const lift = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.6);
    const v = new VmcInput();
    v.set(frame({ Head: toUnity(new Vector3(), turnLeft), LeftUpperLeg: toUnity(new Vector3(), lift) }, { eyeBlinkLeft: 1, eyeLookOutLeft: 1, eyeLookInRight: 1 }), 0);
    const all: RegionSources = { face: 'vmc', head: 'vmc', torso: 'vmc', arms: 'vmc', fingers: 'vmc', legs: 'vmc' };
    const bones = ['head', 'leftUpperLeg', 'rightUpperLeg'];
    const plain = v.pose(all, avatar([], bones), 1, false)!;
    expect(plain.bones.get('head')!.angleTo(turnLeft)).toBeLessThan(1e-6);
    expect(plain.bones.has('leftUpperLeg')).toBe(true);
    const m = v.pose(all, avatar([], bones), 1, true)!;
    const turnRight = turnLeft.clone().invert();
    expect(m.bones.get('head')!.angleTo(turnRight)).toBeLessThan(1e-6);
    expect([...m.bones.keys()].sort()).toEqual(['head', 'rightUpperLeg']);
    expect(m.bones.get('rightUpperLeg')!.angleTo(lift)).toBeLessThan(1e-6); // a pitch reflects to itself
    expect(m.face!.values).toMatchObject({ eyeBlinkRight: 1 });
    expect(m.face!.gaze.yaw).toBeLessThan(-20);
  });

  it('mirrors bone names and splits blends', () => {
    expect(mirrorBoneName('LeftUpperLeg')).toBe('RightUpperLeg');
    expect(mirrorBoneName('RightThumbDistal')).toBe('LeftThumbDistal');
    expect(mirrorBoneName('Hips')).toBe('Hips');
    expect(splitBlends({ EyeBlink_L: 1, A: 0.2 }, false)).toEqual({ arkit: null, other: { EyeBlink_L: 1, A: 0.2 } });
    expect(splitBlends({ eyeBlinkLeft: 1.4, A: 0.2 }, true)).toEqual({ arkit: { eyeBlinkRight: 1 }, other: { A: 0.2 } });
  });
});
