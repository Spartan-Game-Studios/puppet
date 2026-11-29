/**
 * Mocap takes: the format, storage and reading back.
 *
 * A take keeps each source raw and apart, so the studio can re-mix and
 * re-bake it later (another region source, better smoothing, another rig):
 *
 *   take.json     TakeMeta
 *   webcam.jsonl  { t, r }        t: seconds into the take, r: a TrackerResult without its image
 *   vmc.jsonl     the VMC capture format of scripts/fixtures/ (`vpuppet-vmc-capture/1`): a meta
 *                 line, then { t, d, address, types, args } per OSC message, `d` grouping one
 *                 received frame. So scripts/vmc-replay.mjs replays a take's VMC stream, and the
 *                 SlimeVR fixtures read as takes.
 *   events.jsonl  { t, type, ... }  expressions, emotes, calibration
 *
 * Desktop: src-tauri/src/takes.rs. Browser (tests, the web build): in memory.
 */
import { isTauri } from '../app/platform';
import type { BodyMode, TrackerResult } from '../tracking/protocol';
import type { RegionSources, Transform7, VmcInFrame } from '../vmc/vmcInput';

export const TAKE_FORMAT = 'vpuppet-take/1';
export const VMC_CAPTURE_FORMAT = 'vpuppet-vmc-capture/1';
export type Stream = 'webcam' | 'vmc' | 'events';
export const STREAMS: readonly Stream[] = ['webcam', 'vmc', 'events'];

export interface TakeMeta {
  format: typeof TAKE_FORMAT;
  id: string;
  name: string;
  /** ISO time the recording started. */
  createdAt: string;
  /** Seconds. */
  duration: number;
  /** Still being written (a crash leaves this true; the take is still readable). */
  recording: boolean;
  /** The model on the stage, which the studio bakes onto by default. */
  avatar: { id: string | null; name: string | null };
  mode: BodyMode;
  mirror: boolean;
  /** VMC IN was receiving, and which regions it drove. */
  vmcIn: boolean;
  regions: RegionSources;
  /** Lines written per stream. */
  counts: Record<Stream, number>;
  app: string;
}

export interface TakeEvent {
  t: number;
  type: 'expression' | 'emote' | 'calibrate' | 'mode';
  [k: string]: unknown;
}

/** A recorded webcam result: the TrackerResult minus its image and overlay landmarks. */
export type RecordedResult = Omit<TrackerResult, 'face'> & { face?: { blendshapes: Record<string, number>; matrix: number[] | null } | null };

export interface Take {
  meta: TakeMeta;
  webcam: Array<{ t: number; r: RecordedResult }>;
  /** Whole VMC frames as the receiver would have built them (bones replace, blends accumulate). */
  vmc: Array<{ t: number; frame: VmcInFrame }>;
  events: TakeEvent[];
}

// ---------------------------------------------------------------- storage

export interface TakeBackend {
  create(meta: Omit<TakeMeta, 'id'>): Promise<string>;
  append(id: string, stream: Stream, text: string): Promise<void>;
  writeMeta(meta: TakeMeta): Promise<void>;
  read(id: string, stream: Stream | 'take'): Promise<string>;
  list(): Promise<TakeMeta[]>;
  remove(id: string): Promise<void>;
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

const parseMeta = (s: string): TakeMeta | null => {
  try {
    const m = JSON.parse(s) as TakeMeta;
    return m && m.format === TAKE_FORMAT && typeof m.id === 'string' ? m : null;
  } catch {
    return null;
  }
};

export const tauriTakes: TakeBackend = {
  async create(meta) {
    const id = await invoke<string>('take_create', { meta: JSON.stringify(meta) });
    await invoke('take_write_meta', { id, meta: JSON.stringify({ ...meta, id }) });
    return id;
  },
  append: (id, stream, text) => invoke('take_append', { id, stream, text }),
  writeMeta: (meta) => invoke('take_write_meta', { id: meta.id, meta: JSON.stringify(meta) }),
  read: (id, stream) => invoke('take_read', { id, stream }),
  async list() {
    return (await invoke<string[]>('takes_list')).map(parseMeta).filter((m): m is TakeMeta => !!m);
  },
  remove: (id) => invoke('take_delete', { id }),
};

/** In memory: browser builds and tests. */
export function memoryTakes(): TakeBackend & { files: Map<string, string> } {
  const files = new Map<string, string>();
  let n = 0;
  const key = (id: string, s: string) => `${id}/${s}`;
  const b: TakeBackend & { files: Map<string, string> } = {
    files,
    async create(meta) {
      const id = (++n).toString(16).padStart(64, '0');
      files.set(key(id, 'take'), JSON.stringify({ ...meta, id }));
      return id;
    },
    async append(id, stream, text) {
      if (!files.has(key(id, 'take'))) throw new Error(`no take ${id}`);
      files.set(key(id, stream), (files.get(key(id, stream)) ?? '') + text);
    },
    async writeMeta(meta) {
      files.set(key(meta.id, 'take'), JSON.stringify(meta));
    },
    async read(id, stream) {
      return files.get(key(id, stream)) ?? '';
    },
    async list() {
      return [...files.entries()]
        .filter(([k]) => k.endsWith('/take'))
        .map(([, v]) => parseMeta(v))
        .filter((m): m is TakeMeta => !!m)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async remove(id) {
      for (const k of [...files.keys()]) if (k.startsWith(`${id}/`)) files.delete(k);
    },
  };
  return b;
}

export const defaultTakes = (): TakeBackend => (isTauri ? tauriTakes : memoryTakes());

// ---------------------------------------------------------------- reading

const lines = (text: string) =>
  text
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return []; // a line cut short by a crash
      }
    });

interface VmcLine {
  t: number;
  d: number;
  address: string;
  args: Array<string | number>;
}

/**
 * VMC capture lines -> whole frames, built the way src-tauri/src/vmc_in.rs
 * builds them: a bone replaces the last one with its name, blend values wait
 * for /VMC/Ext/Blend/Apply and then persist.
 */
export function vmcFrames(text: string): Take['vmc'] {
  const out: Take['vmc'] = [];
  const bones: Record<string, Transform7> = {};
  const blends: Record<string, number> = {};
  const pending: Record<string, number> = {};
  let root: Transform7 | null = null;
  let t: number | null = null;
  let loaded: number | null = null;
  let tracking: number | null = null;
  let cur: { d: number; t: number } | null = null;
  const emit = () => {
    if (cur) out.push({ t: cur.t, frame: { seq: out.length + 1, bones: { ...bones }, root, blends: { ...blends }, t, loaded, tracking } });
  };
  for (const l of lines(text) as VmcLine[]) {
    if (!('address' in l)) continue;
    if (!cur || cur.d !== l.d) {
      emit();
      cur = { d: l.d, t: l.t };
    }
    const a = l.args;
    switch (l.address) {
      case '/VMC/Ext/Bone/Pos':
        bones[a[0] as string] = a.slice(1, 8) as Transform7;
        break;
      case '/VMC/Ext/Root/Pos':
        root = a.slice(1, 8) as Transform7;
        break;
      case '/VMC/Ext/Blend/Val':
        pending[a[0] as string] = a[1] as number;
        break;
      case '/VMC/Ext/Blend/Apply':
        Object.assign(blends, pending);
        for (const k of Object.keys(pending)) delete pending[k];
        break;
      case '/VMC/Ext/OK':
        loaded = (a[0] as number) ?? null;
        tracking = (a[3] as number) ?? null;
        break;
      case '/VMC/Ext/T':
        t = a[0] as number;
        break;
    }
  }
  emit();
  return out;
}

export async function readTake(backend: TakeBackend, id: string): Promise<Take> {
  const meta = parseMeta(await backend.read(id, 'take'));
  if (!meta) throw new Error(`take ${id}: no readable take.json`);
  const [webcam, vmc, events] = await Promise.all(STREAMS.map((s) => backend.read(id, s)));
  return {
    meta,
    webcam: lines(webcam) as Take['webcam'],
    vmc: vmcFrames(vmc),
    events: (lines(events) as TakeEvent[]).sort((a, b) => a.t - b.t),
  };
}
