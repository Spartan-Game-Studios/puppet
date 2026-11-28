import { describe, expect, it } from 'vitest';
import { Recorder } from '../src/mocap/recorder';
import { memoryTakes, readTake, vmcFrames } from '../src/mocap/takes';
import type { TrackerResult } from '../src/tracking/protocol';
import { DEFAULT_SOURCES, type VmcInFrame } from '../src/vmc/vmcInput';

const fsName = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ fsName)) as { readFileSync(p: URL, enc: 'utf8'): string };

const START = { name: 'Take 1', avatar: { id: 'abc', name: 'Devil' }, mode: 'upper' as const, mirror: true, vmcIn: true, regions: { ...DEFAULT_SOURCES }, app: '0.1.0' };

function clock() {
  let ms = 1000;
  return { now: () => ms, advance: (s: number) => (ms += s * 1000) };
}

const faceResult = (jaw: number): TrackerResult => ({
  type: 'result',
  pipeline: 'face',
  t: 5,
  width: 640,
  height: 480,
  face: { blendshapes: { jawOpen: jaw, eyeBlinkLeft: 0.123456789 }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -40, 1], landmarks2d: new Float32Array(956) },
  timings: { face: 3, pose: 0, hands: 0, total: 3 },
});

const vmc = (seq: number, legX: number, blends: Record<string, number>): VmcInFrame => ({
  seq,
  bones: { Hips: [0, 0.9, 0, 0, 0, 0, 1], LeftUpperLeg: [0.1, -0.05, 0, legX, 0, 0, Math.sqrt(1 - legX * legX)] },
  root: [0, 0, 0, 0, 0, 0, 1],
  blends,
  t: seq / 60,
  loaded: 1,
  tracking: null,
});

describe('takes', () => {
  it('records each source and reads the take back', async () => {
    const backend = memoryTakes();
    const c = clock();
    const rec = new Recorder(backend, c.now);
    const meta = await rec.start(START);
    expect(rec.recording).toBe(true);

    rec.webcam(faceResult(0.2));
    rec.vmc(vmc(1, 0.1, { jawOpen: 0.5, A: 0.1 }));
    rec.vmc(vmc(1, 0.1, { jawOpen: 0.5, A: 0.1 })); // the same frame polled twice: written once
    c.advance(0.5);
    rec.event('emote', { clip: 'builtin:wave' });
    rec.vmc(vmc(2, 0.3, { jawOpen: 0.7, A: 0.1 })); // only jawOpen changed
    rec.webcam(faceResult(0.6));
    c.advance(0.5);
    const done = (await rec.stop())!;

    expect(done.recording).toBe(false);
    expect(done.duration).toBeCloseTo(1, 6);
    expect(done.counts).toEqual({ webcam: 2, vmc: 2, events: 1 });
    expect(rec.webcam(faceResult(1))).toBeUndefined(); // stopped: ignored

    const take = await readTake(backend, meta.id);
    expect(take.meta).toEqual(done);
    expect(take.webcam.map((w) => w.t)).toEqual([0, 0.5]);
    expect(take.webcam[0].r.face).toEqual({ blendshapes: { jawOpen: 0.2, eyeBlinkLeft: 0.123457 }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -40, 1] });
    expect(take.webcam[0].r).not.toHaveProperty('image');

    expect(take.vmc).toHaveLength(2);
    expect(take.vmc[1].t).toBeCloseTo(0.5);
    expect(take.vmc[1].frame.bones.LeftUpperLeg[3]).toBeCloseTo(0.3, 5);
    expect(take.vmc[1].frame.blends).toEqual({ jawOpen: 0.7, A: 0.1 }); // A carried over from the first frame
    expect(take.vmc[0].frame.root).toEqual([0, 0, 0, 0, 0, 0, 1]);
    expect(take.events).toEqual([{ t: 0.5, type: 'emote', clip: 'builtin:wave' }]);

    expect((await backend.list()).map((m) => m.id)).toEqual([meta.id]);
    await backend.remove(meta.id);
    expect(await backend.list()).toEqual([]);
  });

  it('writes the VMC stream in the fixture capture format (vmc-replay plays a take)', async () => {
    const backend = memoryTakes();
    const rec = new Recorder(backend, clock().now);
    const meta = await rec.start(START);
    rec.vmc(vmc(1, 0.1, {}));
    await rec.stop();
    const raw = (await backend.read(meta.id, 'vmc')).trim().split('\n').map((l) => JSON.parse(l));
    expect(raw[0].meta.format).toBe('vpuppet-vmc-capture/1');
    const bone = raw.find((l) => l.address === '/VMC/Ext/Bone/Pos');
    expect(bone).toMatchObject({ d: 0, types: ',sfffffff', args: ['Hips', 0, 0.9, 0, 0, 0, 0, 1] });
  });

  it('reads the SlimeVR fixtures as VMC frames', () => {
    const text = readFileSync(new URL('../scripts/fixtures/slimevr-sit.jsonl', import.meta.url), 'utf8');
    const frames = vmcFrames(text);
    expect(frames.length).toBeGreaterThan(100);
    expect(Object.keys(frames[0].frame.bones)).toHaveLength(20);
    expect(frames.every((f, i) => i === 0 || f.t >= frames[i - 1].t)).toBe(true);
  });

  it('survives a line cut short by a crash', async () => {
    const backend = memoryTakes();
    const rec = new Recorder(backend, clock().now);
    const meta = await rec.start(START);
    rec.webcam(faceResult(0.2));
    await rec.flush();
    await backend.append(meta.id, 'webcam', '{"t":0.3,"r":{"pipel');
    const take = await readTake(backend, meta.id);
    expect(take.webcam).toHaveLength(1);
    expect(take.meta.recording).toBe(true); // never stopped: still marked as recording
  });
});
