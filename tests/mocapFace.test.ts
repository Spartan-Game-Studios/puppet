/**
 * The face in the mocap studio: the bake records the 52 ARKit values per
 * frame (from the webcam, or from VMC when the face region comes from there),
 * and EXPORT GLB puts them on the rig's ARKit-named shapes as morph-target
 * animation.
 */
import { BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Skeleton, SkinnedMesh, Uint16BufferAttribute, type Bone, type Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { unrealRig } from './helpers/syntheticRigs';
import { ARKIT_NAMES } from '../src/core/blendshapes';
import { DEFAULT_SOURCES } from '../src/vmc/vmcInput';
import { TAKE_FORMAT, type Take } from '../src/mocap/takes';

const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync(p: URL): Uint8Array };
const g = globalThis as Record<string, unknown>;
g.self ??= globalThis;
g.createImageBitmap ??= async () => ({ width: 1, height: 1, close() {} });
g.FileReader ??= class {
  result: ArrayBuffer | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(b: Blob) {
    void b.arrayBuffer().then((r) => {
      this.result = r;
      this.onloadend?.();
    });
  }
};
const { loadAvatar } = await import('../src/scene/avatar');
const { DEFAULT_PHYSICS } = await import('../src/physics/stableSprings');
const { bakeTake } = await import('../src/mocap/bake');
const { parseClipFile } = await import('../src/anim/library');
const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
const { arkitIndex, newRigEntry, applyToRig, exportRigGlb } = await import('../src/mocap/rigs');
const { prepareRig } = await import('../src/anim/retargetToRig');

const JAW = ARKIT_NAMES.indexOf('jawOpen');
const BLINK_L = ARKIT_NAMES.indexOf('eyeBlinkLeft');

async function devil() {
  const b = readFileSync(new URL('../test-assets/cc0/devil.vrm', import.meta.url));
  return (await loadAvatar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { ...DEFAULT_PHYSICS })).avatar;
}

function take(over: Partial<Take>): Take {
  return {
    meta: {
      format: TAKE_FORMAT, id: 'a'.repeat(64), name: 'face', createdAt: '', duration: 2, recording: false,
      avatar: { id: null, name: 'Devil' }, mode: 'face', mirror: false, vmcIn: false, regions: { ...DEFAULT_SOURCES },
      counts: { webcam: 0, vmc: 0, events: 0 }, app: 'test',
    },
    webcam: [], vmc: [], events: [],
    ...over,
  };
}

/** The Unreal-like rig with a skinned head mesh carrying three shapes, two of them ARKit (one Unreal/CC-style name). */
async function rigWithFace(): Promise<ArrayBuffer> {
  const { scene, bones } = unrealRig();
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute([0, 1.5, 0, 0.1, 1.5, 0, 0, 1.6, 0], 3));
  geo.setAttribute('skinIndex', new Uint16BufferAttribute(new Array(12).fill(0), 4));
  geo.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const shape = (dy: number) => new Float32BufferAttribute([0, dy, 0, 0, dy, 0, 0, dy, 0], 3);
  geo.morphAttributes.position = [shape(-0.02), shape(0.01), shape(0.03)];
  const mesh = new SkinnedMesh(geo, new MeshBasicMaterial());
  mesh.name = 'Head_Mesh';
  mesh.updateMorphTargets();
  mesh.morphTargetDictionary = { 'blendShape1.JawOpen': 0, eyeBlink_L: 1, Smile: 2 };
  mesh.morphTargetInfluences = [0, 0, 0.25];
  const head = bones.get('head') as Bone;
  mesh.bind(new Skeleton([head]));
  scene.add(mesh);
  return (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
}

/** The names of every node some skin lists as a joint (what Blender, Unity, Unreal make armature bones of). */
function skinJoints(glb: ArrayBuffer): Set<string> {
  const len = new DataView(glb).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, len))) as { nodes: { name?: string }[]; skins?: { joints: number[] }[] };
  return new Set((json.skins ?? []).flatMap((s) => s.joints.map((j) => json.nodes[j].name ?? '')));
}

describe('mocap: the face', () => {
  it('reads the usual ARKit shape namings', () => {
    expect(arkitIndex('jawOpen')).toBe(JAW);
    expect(arkitIndex('JawOpen')).toBe(JAW);
    expect(arkitIndex('jaw_open')).toBe(JAW);
    expect(arkitIndex('blendShape1.jawOpen')).toBe(JAW);
    expect(arkitIndex('ARKit_jawOpen')).toBe(JAW);
    expect(arkitIndex('eyeBlink_L')).toBe(BLINK_L);
    expect(arkitIndex('eyeBlinkL')).toBe(BLINK_L);
    expect(arkitIndex('eyeBlink_R')).toBe(ARKIT_NAMES.indexOf('eyeBlinkRight'));
    expect(arkitIndex('Smile')).toBeUndefined();
    expect(arkitIndex('Fcl_MTH_A')).toBeUndefined();
  });

  it('bakes the webcam face as ARKit values', async () => {
    const webcam = Array.from({ length: 60 }, (_, i) => ({
      t: i / 30,
      r: { type: 'result' as const, pipeline: 'face' as const, t: (i / 30) * 1000, width: 640, height: 480, timings: {} as never, face: { blendshapes: { jawOpen: i < 30 ? 0 : 0.9, eyeBlinkLeft: 0 }, matrix: null } },
    }));
    const baked = await bakeTake(take({ webcam, vmc: [] }), await devil(), { vmc: false });
    const n = ARKIT_NAMES.length;
    expect(baked.arkit.length).toBe(baked.frames * n);
    expect(baked.arkit[5 * n + JAW]).toBeLessThan(0.05);
    expect(baked.arkit[(baked.frames - 1) * n + JAW]).toBeGreaterThan(0.5);
  });

  it('bakes the face from VMC when the face region comes from there', async () => {
    const frame = (t: number, jaw: number) => ({ t, frame: { seq: 0, bones: {}, root: null, blends: { JawOpen: jaw, EyeBlink_L: 1 }, t: null, loaded: 1, tracking: 1 } });
    const vmc = Array.from({ length: 60 }, (_, i) => frame(i / 30, i < 30 ? 0.1 : 0.7));
    const t = take({ vmc });
    t.meta.regions = { ...DEFAULT_SOURCES, face: 'vmc' };
    const baked = await bakeTake(t, await devil(), { webcam: false });
    const n = ARKIT_NAMES.length;
    const last = (baked.frames - 1) * n;
    expect(baked.arkit[last + JAW]).toBeCloseTo(0.7, 5);
    expect(baked.arkit[last + BLINK_L]).toBeCloseTo(1, 5);
    expect(baked.arkit[5 * n + JAW]).toBeCloseTo(0.1, 5);
  });

  it('exports the face as morph animation on the rig, other shapes kept', async () => {
    const vmc = Array.from({ length: 31 }, (_, i) => ({ t: i / 30, frame: { seq: 0, bones: {}, root: null, blends: { jawOpen: i / 30 }, t: null, loaded: 1, tracking: 1 } }));
    const t = take({ vmc });
    t.meta.duration = 1;
    t.meta.regions = { ...DEFAULT_SOURCES, face: 'vmc' };
    const baked = await bakeTake(t, await devil(), { webcam: false });

    const { loaded } = await newRigEntry('Face.glb', 'glb', await rigWithFace());
    expect(loaded.face.found).toBe(2);
    // From the GLB only the head is a joint (its neck is a plain node): the
    // rest pose must still be the rig's own, not tipped over.
    const ref = prepareRig(unrealRig().scene);
    expect(loaded.target.basis.angleTo(ref.basis)).toBeLessThan(1e-3);
    expect(loaded.target.hipHeight).toBeCloseTo(ref.hipHeight, 3);
    const clip = applyToRig(baked.clip, loaded, 'off');
    const glb = await exportRigGlb(loaded, clip, { name: 'Talk', face: baked.arkit });
    const file = await parseClipFile(glb, 'glb');
    const anim = file.clips[0];
    const track = anim.tracks.find((tr) => tr.name.endsWith('.morphTargetInfluences'))!;
    expect(track).toBeDefined();
    let mesh: Mesh | null = null;
    file.root.traverse((o) => {
      if ((o as Mesh).morphTargetInfluences?.length && !mesh) mesh = o as Mesh;
    });
    const dict = mesh!.morphTargetDictionary!;
    const count = mesh!.morphTargetInfluences!.length;
    const jawMorph = dict['blendShape1.JawOpen'];
    const smileMorph = dict.Smile;
    const keys = track.times.length;
    expect(keys).toBe(baked.frames);
    expect(track.values[(keys - 1) * count + jawMorph]).toBeCloseTo(1, 4);
    expect(track.values[15 * count + jawMorph]).toBeCloseTo(0.5, 4);
    expect(track.values[15 * count + smileMorph]).toBeCloseTo(0.25, 4); // not ARKit: keeps its weight

    // Skeleton only: no meshes, so no face track.
    const skelGlb = await exportRigGlb(loaded, clip, { skeletonOnly: true, face: baked.arkit });
    const skel = await parseClipFile(skelGlb, 'glb');
    expect(skel.clips[0].tracks.some((tr) => tr.name.endsWith('.morphTargetInfluences'))).toBe(false);

    // The head mesh is skinned to the head alone; every mapped bone must still
    // be a joint, or tools import the rest as empties instead of an armature.
    const mapped = [...loaded.target.nodes.values()].map((n) => n.name);
    expect(mapped.length).toBeGreaterThan(15);
    for (const bytes of [glb, skelGlb]) {
      const joints = skinJoints(bytes);
      expect(mapped.filter((n) => !joints.has(n))).toEqual([]);
    }
    // And the rig itself is left as it was.
    let skinned = 0;
    loaded.root.traverse((o) => (skinned += (o as { isSkinnedMesh?: boolean }).isSkinnedMesh ? 1 : 0));
    expect(skinned).toBe(1);
  });
});
