/**
 * The mocap bake on a real model (test-assets/cc0/devil.vrm, a VRM 0.x, so
 * the -Z normalized space is exercised) with a real recording: the SlimeVR
 * `sit` fixture read as a take.
 */
import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SOURCES } from '../src/vmc/vmcInput';
import { TAKE_FORMAT, vmcFrames, type Take } from '../src/mocap/takes';

const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync(p: URL, enc?: 'utf8'): string & Uint8Array };
// three's GLTFLoader expects a browser; these two are all it touches for this model.
(globalThis as Record<string, unknown>).self ??= globalThis;
(globalThis as Record<string, unknown>).createImageBitmap ??= async () => ({ width: 1, height: 1, close() {} });
// GLTFExporter's binary writer reads its Blob with a FileReader.
(globalThis as Record<string, unknown>).FileReader ??= class {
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
const { bindClip } = await import('../src/anim/retarget');
const { targetRig } = await import('../src/anim/target');
const { bakedToGlb } = await import('../src/mocap/clipGlb');
const { parseClipFile, extractAll } = await import('../src/anim/library');

async function devil() {
  const b = readFileSync(new URL('../test-assets/cc0/devil.vrm', import.meta.url)) as unknown as Uint8Array;
  return (await loadAvatar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { ...DEFAULT_PHYSICS })).avatar;
}

function sitTake(): Take {
  const vmc = vmcFrames(readFileSync(new URL('../scripts/fixtures/slimevr-sit.jsonl', import.meta.url), 'utf8'));
  return {
    meta: {
      format: TAKE_FORMAT,
      id: 'f'.repeat(64),
      name: 'sit',
      createdAt: '2026-11-28T00:00:00Z',
      duration: vmc.at(-1)!.t,
      recording: false,
      avatar: { id: null, name: 'Devil' },
      mode: 'face',
      mirror: true,
      vmcIn: true,
      regions: { ...DEFAULT_SOURCES, torso: 'vmc', legs: 'vmc' },
      counts: { webcam: 0, vmc: vmc.length, events: 0 },
      app: 'test',
    },
    webcam: [],
    vmc,
    events: [],
  };
}

const DOWN = new Vector3(0, -1, 0);
const dir = (clip: { deltas: Map<string, Float32Array>; restDirs: Map<string, Vector3> }, bone: string, f: number) =>
  clip.restDirs.get(bone)!.clone().applyQuaternion(new Quaternion().fromArray(clip.deltas.get(bone)!, f * 4));

describe('mocap bake', () => {
  it('bakes a SlimeVR take into a clip that sits', async () => {
    const a = await devil();
    const baked = await bakeTake(sitTake(), a);
    expect(baked.fps).toBe(30);
    expect(baked.frames).toBeGreaterThan(140);
    const last = baked.frames - 1;
    const thigh = dir(baked.clip, 'leftUpperLeg', last);
    const shin = dir(baked.clip, 'leftLowerLeg', last);
    expect(thigh.z).toBeGreaterThan(0.7); // thighs forward, toward the camera
    expect(shin.angleTo(DOWN)).toBeLessThan((35 * Math.PI) / 180); // shins down
    // The face stayed with the (absent) webcam: a VMC-only take moves no expressions.
    expect(Math.max(...baked.expressions.values)).toBeLessThan(0.05);
  });

  it('is deterministic, and binds back onto the same model exactly', async () => {
    const a1 = await devil();
    const a2 = await devil();
    const b1 = await bakeTake(sitTake(), a1);
    const b2 = await bakeTake(sitTake(), a2);
    for (const [bone, d] of b1.clip.deltas) expect(Array.from(b2.clip.deltas.get(bone)!)).toEqual(Array.from(d));

    // bindClip back onto the model: the local rotations it gives are the ones the bake sampled.
    const bound = bindClip(b1.clip, targetRig(a1), { rootMotion: 'off' });
    const f = b1.frames - 1;
    const q = new Quaternion();
    for (const bone of ['hips', 'spine', 'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg']) {
      const local = q.fromArray(bound.bones.get(bone)!, f * 4);
      const vrm0Local = new Quaternion(-local.x, local.y, -local.z, local.w); // solver -> VRM 0.x normalized
      expect(vrm0Local.angleTo(a1.bone(bone)!.quaternion)).toBeLessThan(1e-3); // float32 storage
    }
  });

  it('bakes only the span asked for', async () => {
    const a = await devil();
    const baked = await bakeTake(sitTake(), a, { from: 1, to: 2 });
    expect(baked.frames).toBe(31);
    expect(baked.from).toBe(1);
    expect(baked.to).toBeCloseTo(2, 6);
  });

  it('saves as a GLB the clip importer reads back as the same motion', async () => {
    const a = await devil();
    const baked = await bakeTake(sitTake(), a);
    const glb = await bakedToGlb(baked, a);
    expect(new TextDecoder().decode(new Uint8Array(glb, 0, 4))).toBe('glTF');
    const { clips, errors } = extractAll(await parseClipFile(glb, 'glb'));
    expect(errors).toEqual([]);
    expect(clips).toHaveLength(1);
    const back = clips[0];
    expect(back.rig).toBe('vrm');
    // Compare world directions of the limbs at a few frames (the importer resamples at its own rate).
    const errs: number[] = [];
    for (const time of [0, 2, (baked.frames - 1) / baked.fps]) {
      const fa = Math.round(time * baked.fps);
      const fb = Math.min(back.frames - 1, Math.round(time * back.fps));
      for (const bone of ['spine', 'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'leftUpperArm']) {
        const deg = (dir(baked.clip, bone, fa).angleTo(dir(back, bone, fb)) * 180) / Math.PI;
        errs.push(deg);
      }
    }
    // The importer measures "up" from the file's rest pose (head - hips); this model's head sits about 1°
    // ahead of its hips, so the whole clip comes back tilted by that one fixed angle, the same for every
    // imported clip. What must hold: small, and the same for every bone and frame (no motion error).
    expect(Math.max(...errs)).toBeLessThan(1.5);
    expect(Math.max(...errs) - Math.min(...errs)).toBeLessThan(0.1);
  });
});
