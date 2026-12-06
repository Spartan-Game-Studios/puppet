/**
 * Tracking results -> the avatar: the part of tracker.onResult (src/main.ts)
 * that drives a model. Shared by live tracking and the mocap bake
 * (src/mocap/bake.ts), so a baked take moves exactly the way it did live.
 *
 * Face: FaceProcessor (mirror, calibration, smoothing, gains), except while a
 * hand covers the face: FaceLandmarker still returns one then, but its head
 * pose and mouth go wrong, so the last good face holds for up to 3 s.
 * Body: one-euro filtered pose, plus hands in HANDS mode.
 */
import { PoseFilter } from '../core/poseFilter';
import type { Avatar } from '../scene/avatar';
import { faceCovered } from './faceOcclusion';
import type { FaceProcessor, FaceState } from './faceProcessor';
import type { BodyMode, FaceResult, TrackerResult } from './protocol';

/** A live result, or a recorded one (no image, no overlay landmarks). */
export type ResultLike = Omit<TrackerResult, 'face' | 'type'> & { face?: Pick<FaceResult, 'blendshapes' | 'matrix'> | null };

export class TrackingApplier {
  /** The last body result (its hands decide whether the face is covered). */
  lastBody: ResultLike | null = null;
  faceHeld = false;
  /** The last face given to the avatar (the mocap bake records its values). */
  lastFace: FaceState | null = null;
  private faceHeldSince: number | null = null;

  constructor(
    readonly face: FaceProcessor,
    readonly poseFilter: PoseFilter = new PoseFilter(),
  ) {}

  apply(r: ResultLike, avatar: Avatar | null, mode: BodyMode): void {
    const t = r.t / 1000;
    if (r.pipeline === 'face') {
      const lb = this.lastBody;
      const covered = mode === 'hands' && !!r.face && faceCovered((lb?.hands ?? []).map((h) => h.landmarks), lb?.pose?.image, r.width / r.height);
      this.faceHeldSince = covered ? (this.faceHeldSince ?? t) : null;
      this.faceHeld = covered && t - this.faceHeldSince! < 3;
      if (r.face && !this.faceHeld) {
        this.lastFace = this.face.process(r.face as FaceResult, t);
        avatar?.setFace(this.lastFace);
      }
    } else {
      this.lastBody = r;
      if (avatar && mode !== 'face' && r.pose) {
        // A hands update re-sends a pose that is already filtered.
        const pose = (r.handsUpdate && this.poseFilter.last) || this.poseFilter.filter(r.pose, t);
        avatar.setBody({ poseWorld: pose.world, poseImage: pose.image, hands: mode === 'hands' ? (r.hands ?? []) : [], aspect: r.width / r.height, handStatus: mode === 'hands' ? r.handStatus : undefined });
      }
    }
  }
}
