/**
 * Bake: a take -> an animation, by replaying it through VPuppet's own
 * solvers on an off-stage avatar at a fixed rate. The result is what the
 * user saw live (filters, the covered-face hold, region routing), and a take
 * can be baked again with other choices: which streams, which regions VMC
 * drives, which part of the take.
 *
 * Per frame: webcam results up to that time go through TrackingApplier (the
 * live code path), the newest VMC frame goes through VmcInput, the avatar
 * steps by 1/fps, and its normalized bones are sampled. Normalized bones are
 * identity at the T-pose, so a bone's world rotation *is* its delta from rest:
 * that is a SourceClip (src/anim/retarget.ts) with no further math, ready for
 * bindClip (any VRM) or retargetToRig (any imported rig).
 */
import { Quaternion, Vector3 } from 'three';
import { ARKIT_NAMES, arkitIndex } from '../core/blendshapes';
import { DIR_CHILD, VRM_BONES, VRM_PARENT } from '../anim/rigMap';
import { toVrmBone, toVrmDir, type SourceClip } from '../anim/retarget';
import { targetRig } from '../anim/target';
import type { Avatar } from '../scene/avatar';
import { TrackingApplier } from '../tracking/apply';
import { FaceProcessor } from '../tracking/faceProcessor';
import type { BodyMode } from '../tracking/protocol';
import { VmcInput, type RegionSources } from '../vmc/vmcInput';
import type { Take } from './takes';

export const BAKE_FPS = 30;

export interface BakeOptions {
  fps?: number;
  /** Seconds into the take. */
  from?: number;
  to?: number;
  /** Feed the webcam stream (face, body, hands as recorded). */
  webcam?: boolean;
  /** Feed the VMC stream, driving `regions`. */
  vmc?: boolean;
  regions?: RegionSources;
  mode?: BodyMode;
  mirror?: boolean;
  /** Face processing as on the stage (calibration, gains, smoothing). */
  face?: { calibration?: FaceProcessor['calibration']; gains?: FaceProcessor['gains']; smoothing?: number };
  /** Called every few frames: 0..1. */
  onProgress?: (p: number) => void;
}

export interface BakedTake {
  clip: SourceClip;
  /** The model's expression names and their values per frame (frames × names). */
  expressions: { names: string[]; values: Float32Array };
  /**
   * The face as the 52 ARKit values per frame (frames × ARKIT_NAMES, in that
   * order), whatever the model: from the webcam after calibration and gains, or
   * from VMC when the face region comes from there. Exported as morph-target
   * animation onto rigs with ARKit-named shapes. Holds the last face seen.
   */
  arkit: Float32Array;
  fps: number;
  frames: number;
  /** The span of the take baked, seconds. */
  from: number;
  to: number;
}

const _q = new Quaternion();

/** Received blend shapes (any naming VMC senders use) -> ARKit slots; false if none matched. */
function blendsToArkit(blends: Record<string, number>, out: Float32Array): boolean {
  let any = false;
  for (const [name, v] of Object.entries(blends)) {
    const i = arkitIndex(name);
    if (i !== undefined && Number.isFinite(v)) {
      out[i] = Math.min(1, Math.max(0, v));
      any = true;
    }
  }
  return any;
}

/** Bake on `avatar`. Its pose is left wherever the last frame put it. */
export async function bakeTake(take: Take, avatar: Avatar, o: BakeOptions = {}): Promise<BakedTake> {
  const fps = o.fps ?? BAKE_FPS;
  const from = Math.max(0, o.from ?? 0);
  const to = Math.min(take.meta.duration || Infinity, o.to ?? Infinity, lastTime(take));
  const frames = Math.max(1, Math.floor((to - from) * fps) + 1);
  const mode = o.mode ?? take.meta.mode;
  const regions = o.regions ?? take.meta.regions;
  const useWebcam = o.webcam ?? take.webcam.length > 0;
  const useVmc = o.vmc ?? take.vmc.length > 0;

  const face = new FaceProcessor();
  face.mirror = o.mirror ?? take.meta.mirror;
  if (o.face?.calibration) face.calibration = o.face.calibration;
  if (o.face?.gains) face.gains = o.face.gains;
  face.setSmoothing(o.face?.smoothing ?? 0.5);
  const applier = new TrackingApplier(face);
  const vmc = new VmcInput();
  avatar.drive.mode = mode;
  avatar.drive.mirror = face.mirror;

  const vrm0 = avatar.isVrm0;
  const rig = targetRig(avatar);
  const hipsNode = avatar.bone('hips');
  const hipsRest = hipsNode?.position.clone() ?? new Vector3();
  const order = VRM_BONES.filter((b) => avatar.bone(b));
  const deltas = new Map(order.map((b) => [b, new Float32Array(frames * 4)]));
  const hips = new Float32Array(frames * 3);
  const names = [...avatar.expressionNames];
  const values = new Float32Array(frames * names.length);
  const arkit = new Float32Array(frames * ARKIT_NAMES.length);
  const faceNow = new Float32Array(ARKIT_NAMES.length);
  const world = new Map<string, Quaternion>();

  // Warm up from the take's start so the filters have settled by `from`.
  let wi = 0;
  let vi = 0;
  const dt = 1 / fps;
  const step = (time: number) => {
    if (useWebcam) for (; wi < take.webcam.length && take.webcam[wi].t <= time; wi++) applier.apply(take.webcam[wi].r, avatar, mode);
    else wi = take.webcam.length;
    if (useVmc) {
      while (vi < take.vmc.length && take.vmc[vi].t <= time) vi++;
      if (vi > 0) vmc.set(take.vmc[vi - 1].frame, time * 1000);
      avatar.external = vmc.pose(regions, avatar, time * 1000);
    }
    avatar.update(dt);
  };
  for (let time = 0; time < from; time += dt) step(time);

  for (let f = 0; f < frames; f++) {
    step(from + f / fps);
    world.clear();
    for (const b of order) {
      // Solver-space local -> world, down the humanoid hierarchy the avatar has.
      const local = toVrmBone(_q.copy(avatar.bone(b)!.quaternion), vrm0, new Quaternion());
      let p = VRM_PARENT[b];
      while (p && !world.has(p)) p = VRM_PARENT[p];
      const w = p ? world.get(p)!.clone().multiply(local) : local;
      world.set(b, w);
      w.toArray(deltas.get(b)!, f * 4);
    }
    if (hipsNode) {
      const d = toVrmDir(hipsNode.position.clone().sub(hipsRest), vrm0).divideScalar(rig.hipHeight);
      d.toArray(hips, f * 3);
    }
    names.forEach((n, i) => (values[f * names.length + i] = avatar.expressionValues.get(n) ?? 0));
    const vmcFace = useVmc && regions.face === 'vmc' && vi > 0 && blendsToArkit(take.vmc[vi - 1].frame.blends, faceNow);
    if (!vmcFace && applier.lastFace) ARKIT_NAMES.forEach((a, i) => (faceNow[i] = applier.lastFace!.values[a] ?? 0));
    arkit.set(faceNow, f * ARKIT_NAMES.length);
    if (f % 15 === 0) {
      o.onProgress?.(f / frames);
      await new Promise((r) => setTimeout(r, 0)); // keep the UI alive on long takes
    }
  }
  o.onProgress?.(1);
  avatar.external = null;

  const restDirs = new Map<string, Vector3>();
  for (const b of Object.keys(DIR_CHILD)) {
    const d = rig.restDirs.get(b);
    if (d && deltas.has(b)) restDirs.set(b, d.clone());
  }
  return {
    clip: { name: take.meta.name, rig: 'vrm', fps, frames, deltas, restDirs, hips },
    expressions: { names, values },
    arkit,
    fps,
    frames,
    from,
    to: from + (frames - 1) / fps,
  };
}

/** The last time any stream has data (a crashed take has duration 0). */
function lastTime(take: Take): number {
  return Math.max(take.webcam.at(-1)?.t ?? 0, take.vmc.at(-1)?.t ?? 0, take.events.at(-1)?.t ?? 0);
}
