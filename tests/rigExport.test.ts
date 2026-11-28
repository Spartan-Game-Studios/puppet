/**
 * The mocap studio's last step: a baked take (devil.vrm + the SlimeVR sit
 * recording) applied to an imported rig and exported as GLB. The rig is the
 * Unreal-like synthetic one (arbitrary bone orientations, a twist bone, Z-up
 * facing -Y), saved as a GLB the way a user's file arrives.
 */
import { Quaternion, Vector3, type Object3D } from 'three';
import { describe, expect, it } from 'vitest';
import { unrealRig } from './helpers/syntheticRigs';
import { DEFAULT_SOURCES } from '../src/vmc/vmcInput';
import { TAKE_FORMAT, vmcFrames, type Take } from '../src/mocap/takes';

const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync(p: URL, enc?: 'utf8'): string & Uint8Array };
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
const { parseClipFile, extractAll } = await import('../src/anim/library');
const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
const { newRigEntry, loadRig, applyToRig, exportRigGlb, withOffsets, mirrorOffset } = await import('../src/mocap/rigs');

async function bakedSit() {
  const b = readFileSync(new URL('../test-assets/cc0/devil.vrm', import.meta.url)) as unknown as Uint8Array;
  const avatar = (await loadAvatar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { ...DEFAULT_PHYSICS })).avatar;
  const vmc = vmcFrames(readFileSync(new URL('../scripts/fixtures/slimevr-sit.jsonl', import.meta.url), 'utf8'));
  const take: Take = {
    meta: { format: TAKE_FORMAT, id: 'e'.repeat(64), name: 'sit', createdAt: '', duration: vmc.at(-1)!.t, recording: false, avatar: { id: null, name: 'Devil' }, mode: 'face', mirror: true, vmcIn: true, regions: { ...DEFAULT_SOURCES }, counts: { webcam: 0, vmc: vmc.length, events: 0 }, app: 'test' },
    webcam: [],
    vmc,
    events: [],
  };
  return bakeTake(take, avatar);
}

/** The rig as the GLB a user would import (no animation). */
async function unrealGlb(): Promise<ArrayBuffer> {
  const { scene } = unrealRig();
  return (await new GLTFExporter().parseAsync(scene, { binary: true })) as ArrayBuffer;
}

const dir = (clip: { deltas: Map<string, Float32Array>; restDirs: Map<string, Vector3> }, bone: string, f: number) =>
  clip.restDirs.get(bone)!.clone().applyQuaternion(new Quaternion().fromArray(clip.deltas.get(bone)!, f * 4));
const LIMBS = ['spine', 'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg', 'leftUpperArm', 'leftLowerArm'];

describe('mocap: apply to an imported rig and export', () => {
  it('detects the rig, applies the bake and exports a GLB that reads back as the same motion', async () => {
    const baked = await bakedSit();
    const bytes = await unrealGlb();
    const { entry, loaded } = await newRigEntry('Mannequin.glb', 'glb', bytes);
    expect(entry.family).toBe('unreal');
    expect(entry.score).toBeGreaterThan(0.9);
    expect(entry.name).toBe('Mannequin');

    const rigClip = applyToRig(baked.clip, loaded, 'off');
    expect(rigClip.frames).toBe(baked.frames);
    expect(rigClip.rotations.has('thigh_l')).toBe(true);

    for (const skeletonOnly of [true, false]) {
      const glb = await exportRigGlb(loaded, rigClip, { name: 'Sit', skeletonOnly });
      const { clips, errors } = extractAll(await parseClipFile(glb, 'glb'));
      expect(errors).toEqual([]);
      expect(clips).toHaveLength(1);
      const back = clips[0];
      expect(back.rig).toBe('unreal');
      // As with any imported clip, the importer's frame comes from the file's rest pose: allow one
      // fixed tilt, but every bone at every frame must agree (no motion error).
      const errs: number[] = [];
      for (const f of [0, Math.floor(baked.frames / 2), baked.frames - 1]) {
        const fb = Math.min(back.frames - 1, Math.round((f / baked.fps) * back.fps));
        for (const bone of LIMBS) errs.push((dir(baked.clip, bone, f).angleTo(dir(back, bone, fb)) * 180) / Math.PI);
      }
      expect(Math.max(...errs), `skeletonOnly=${skeletonOnly}`).toBeLessThan(2);
      expect(Math.max(...errs) - Math.min(...errs)).toBeLessThan(0.6);
    }
    // Exporting left the loaded scene at its rest pose.
    const restQ = loaded.target.restLocal.get(loaded.root.getObjectByName('thigh_l') as Object3D)!;
    expect(loaded.root.getObjectByName('thigh_l')!.quaternion.angleTo(restQ)).toBeLessThan(1e-6);
  });

  it('a bone offset turns that bone and leaves its children moving as before', async () => {
    const baked = await bakedSit();
    const turned = withOffsets(baked.clip, { leftUpperArm: [0, 0, 30] });
    const f = baked.frames - 1;
    expect((dir(turned, 'leftUpperArm', f).angleTo(dir(baked.clip, 'leftUpperArm', f)) * 180) / Math.PI).toBeCloseTo(30, 0);
    expect(dir(turned, 'leftLowerArm', f).angleTo(dir(baked.clip, 'leftLowerArm', f))).toBeLessThan(1e-6);
    expect(withOffsets(baked.clip, { leftUpperArm: [0, 0, 0] })).toBe(baked.clip); // nothing to do: same clip
  });

  it('mirrors an offset to the other side, and a corrected map is used', async () => {
    expect(mirrorOffset('leftUpperArm', [10, 20, 30])).toEqual(['rightUpperArm', [10, -20, -30]]);
    expect(mirrorOffset('spine', [5, 6, 7])).toEqual(['spine', [5, -6, -7]]);
    const bytes = await unrealGlb();
    const { entry } = await newRigEntry('ue.glb', 'glb', bytes);
    // The user maps chest to spine_04 instead of what detection picked.
    const fixed = await loadRig({ ...entry, map: { chest: 'spine_04' } }, bytes);
    expect(fixed.target.nodes.get('chest')!.name).toBe('spine_04');
    const dropped = await loadRig({ ...entry, map: { leftHand: '' } }, bytes);
    expect(dropped.target.nodes.has('leftHand')).toBe(false);
  });
});
