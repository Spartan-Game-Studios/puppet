/**
 * RECORD: writes a take while the stage runs (format: ./takes.ts).
 *
 * Taps, each called by its source as data arrives:
 *  - `webcam(r)` from tracker.onResult (src/main.ts), before anything uses it;
 *  - `vmc(frame)` when VMC IN gets a new frame (src/app/vmcInUi.ts);
 *  - `event(...)` for expressions, emotes and calibration (src/anim/features.ts, main.ts).
 *
 * Lines are buffered and written every half second (or sooner when a buffer
 * grows), so recording costs one IPC call per stream per flush, not per frame.
 * Numbers keep 6 significant digits: far below tracking noise, a third of the size.
 */
import type { TrackerResult } from '../tracking/protocol';
import type { VmcInFrame } from '../vmc/vmcInput';
import { STREAMS, TAKE_FORMAT, VMC_CAPTURE_FORMAT, type RecordedResult, type Stream, type TakeBackend, type TakeEvent, type TakeMeta } from './takes';

export type TakeStart = Omit<TakeMeta, 'format' | 'id' | 'duration' | 'recording' | 'counts' | 'createdAt'>;

const FLUSH_MS = 500;
const FLUSH_BYTES = 256 * 1024;

const round = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(6)) : v);
const line = (o: unknown) => JSON.stringify(o, round) + '\n';

/** What a recorded webcam result keeps: everything but the image and the overlay's 478 face points. */
export function compactResult(r: TrackerResult): RecordedResult {
  const { face, ...rest } = r;
  return {
    ...rest,
    ...(face !== undefined ? { face: face && { blendshapes: face.blendshapes, matrix: face.matrix } } : {}),
  };
}

export class Recorder {
  meta: TakeMeta | null = null;
  private t0 = 0;
  private buf: Record<Stream, string[]> = { webcam: [], vmc: [], events: [] };
  private bytes = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private vmcSeq = -1;
  private vmcD = 0;
  private lastBlends: Record<string, number> = {};
  /** The last write error (the recording keeps going; the UI shows it). */
  error: string | null = null;

  constructor(
    private backend: TakeBackend,
    private now: () => number = () => performance.now(),
  ) {}

  get recording(): boolean {
    return !!this.meta?.recording;
  }

  /** Seconds since start. */
  get elapsed(): number {
    return this.meta ? (this.now() - this.t0) / 1000 : 0;
  }

  async start(info: TakeStart): Promise<TakeMeta> {
    if (this.meta?.recording) return this.meta;
    const createdAt = new Date().toISOString();
    const base = { ...info, format: TAKE_FORMAT, createdAt, duration: 0, recording: true, counts: { webcam: 0, vmc: 0, events: 0 } } as const;
    const id = await this.backend.create(base);
    this.meta = { ...base, id };
    this.t0 = this.now();
    this.buf = { webcam: [], vmc: [], events: [] };
    this.bytes = 0;
    this.vmcSeq = -1;
    this.vmcD = 0;
    this.lastBlends = {};
    this.error = null;
    this.push('vmc', line({ meta: { format: VMC_CAPTURE_FORMAT, source: 'VPuppet take', take: id, startedAt: createdAt } }), false);
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    return this.meta;
  }

  webcam(r: TrackerResult): void {
    if (!this.recording) return;
    this.push('webcam', line({ t: this.elapsed, r: compactResult(r) }));
  }

  /**
   * A VMC frame as VMC IN holds it. Written as the OSC messages that would
   * rebuild it: every bone each frame, blend shapes only when they change.
   */
  vmc(f: VmcInFrame): void {
    if (!this.recording || f.seq === this.vmcSeq) return;
    this.vmcSeq = f.seq;
    const t = this.elapsed;
    const d = this.vmcD++;
    const msg = (address: string, types: string, args: Array<string | number>) => this.push('vmc', line({ t, d, address, types, args }), false);
    if (f.t != null) msg('/VMC/Ext/T', ',f', [f.t]);
    if (f.loaded != null) msg('/VMC/Ext/OK', f.tracking != null ? ',iiii' : ',i', f.tracking != null ? [f.loaded, 0, 0, f.tracking] : [f.loaded]);
    if (f.root) msg('/VMC/Ext/Root/Pos', ',sfffffff', ['root', ...f.root]);
    for (const [name, tr] of Object.entries(f.bones)) msg('/VMC/Ext/Bone/Pos', ',sfffffff', [name, ...tr]);
    let changed = false;
    for (const [name, v] of Object.entries(f.blends)) {
      if (this.lastBlends[name] === v) continue;
      this.lastBlends[name] = v;
      msg('/VMC/Ext/Blend/Val', ',sf', [name, v]);
      changed = true;
    }
    if (changed) msg('/VMC/Ext/Blend/Apply', ',', []);
    this.meta!.counts.vmc++;
    this.maybeFlush();
  }

  event(type: TakeEvent['type'], data: Record<string, unknown> = {}): void {
    if (!this.recording) return;
    this.push('events', line({ t: this.elapsed, type, ...data }));
  }

  async stop(): Promise<TakeMeta | null> {
    if (!this.meta?.recording) return this.meta;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.meta.duration = this.elapsed;
    this.meta.recording = false;
    await this.flush();
    await this.writing;
    try {
      await this.backend.writeMeta(this.meta);
    } catch (e) {
      this.error = String(e);
    }
    return this.meta;
  }

  private push(stream: Stream, text: string, count = true): void {
    this.buf[stream].push(text);
    this.bytes += text.length;
    if (count) this.meta!.counts[stream]++;
    this.maybeFlush();
  }

  private maybeFlush(): void {
    if (this.bytes > FLUSH_BYTES) void this.flush();
  }

  /** Write what's buffered, in order (writes are chained so lines never interleave). */
  flush(): Promise<void> {
    const meta = this.meta;
    if (!meta) return this.writing;
    const batch = STREAMS.map((s) => [s, this.buf[s].join('')] as const).filter(([, t]) => t);
    this.buf = { webcam: [], vmc: [], events: [] };
    this.bytes = 0;
    if (!batch.length) return this.writing;
    this.writing = this.writing.then(async () => {
      for (const [s, text] of batch) {
        try {
          await this.backend.append(meta.id, s, text);
        } catch (e) {
          this.error = String(e);
        }
      }
    });
    return this.writing;
  }
}
