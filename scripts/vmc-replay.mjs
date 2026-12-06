#!/usr/bin/env node
// Replays a VMC capture (scripts/slimevr-capture.mjs / slimevr-rig.mjs fixtures format:
// scripts/fixtures/slimevr-<motion>.jsonl, or your own recording of real trackers) into a VMC
// receiver such as VPuppet's VMC IN, at the recorded timing. No SlimeVR server needed.
//
//   node scripts/vmc-replay.mjs <capture.jsonl | motion> [options]
//     <motion>          idle | sit | walk | lean | squat: scripts/fixtures/slimevr-<motion>.jsonl
//     --port <n>        receiver port                                 [39539]
//     --host <ip>       receiver address                              [127.0.0.1]
//     --loop            start over at the end (default: play once)
//     --speed <x>       playback speed                                [1]
//     --drift <deg/min> add yaw drift to Hips (about the vertical), like 6-axis IMUs between
//                       resets; try it with KEEP THE BODY FACING THE CAMERA on and off   [0]
//     --noise <deg>     add per-bundle jitter to every bone, up to this many degrees  [0]
//
// Each group of lines with the same `d` was one OSC bundle (one SlimeVR frame) and goes out as one.
import dgram from 'node:dgram';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeBundle, encodeMessage } from './lib/osc.mjs';
import { imperfect } from './lib/slimevr-motion.mjs';

const argv = process.argv.slice(2);
const o = { port: 39539, host: '127.0.0.1', loop: false, speed: 1, drift: 0, noise: 0, src: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--port') o.port = Number(next());
  else if (a === '--host') o.host = next();
  else if (a === '--loop') o.loop = true;
  else if (a === '--speed') o.speed = Number(next());
  else if (a === '--drift') o.drift = Number(next());
  else if (a === '--noise') o.noise = Number(next());
  else if (a === '-h' || a === '--help') {
    console.log('see the header of scripts/vmc-replay.mjs');
    process.exit(0);
  } else if (!o.src) o.src = a;
  else throw new Error(`unknown option ${a}`);
}
if (!o.src) throw new Error('usage: node scripts/vmc-replay.mjs <capture.jsonl | motion> [--port n] [--loop] [--drift deg/min]');
const file = existsSync(o.src) ? o.src : fileURLToPath(new URL(`./fixtures/slimevr-${o.src}.jsonl`, import.meta.url));

const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const meta = lines.find((l) => l.meta)?.meta ?? {};
/** [{ t, messages: [{ address, types, args }] }] in order. */
const bundles = [];
for (const l of lines.filter((l) => l.address)) {
  const last = bundles.at(-1);
  if (last && last.d === l.d) last.messages.push(l);
  else bundles.push({ d: l.d, t: l.t, messages: [l] });
}
if (!bundles.length) throw new Error(`${file}: no messages`);
const span = bundles.at(-1).t - bundles[0].t;
console.log(`vmc-replay: ${bundles.length} bundles over ${span.toFixed(1)} s (${meta.motion ?? 'capture'}) -> ${o.host}:${o.port}${o.loop ? ', looping' : ''}${o.drift ? `, drift ${o.drift} deg/min` : ''}${o.noise ? `, noise ${o.noise} deg` : ''}`);

// Unity [x, y, z, w] <-> the motion library's [w, x, y, z]. A rotation about +Y is a turn about the
// vertical in Unity's frame too (only its direction flips with the handedness), so it is yaw drift.
function perturb(m, i, elapsed, n) {
  if (m.address !== '/VMC/Ext/Bone/Pos' || (!o.drift && !o.noise)) return m;
  const isHips = m.args[0] === 'Hips';
  const [x, y, z, w] = m.args.slice(4, 8);
  const q = imperfect([w, x, y, z], 0, elapsed, n * 64 + i, { drift: isHips ? o.drift : 0, noise: o.noise });
  return { ...m, args: [...m.args.slice(0, 4), q[1], q[2], q[3], q[0]] };
}

const sock = dgram.createSocket('udp4');
const start = performance.now();
let sent = 0;
let lap = 0;
let n = 0;
async function play() {
  for (;;) {
    for (const b of bundles) {
      const due = start + (((lap * (span + 1 / 30) + (b.t - bundles[0].t)) / o.speed) * 1000);
      const wait = due - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const elapsed = (performance.now() - start) / 1000;
      const buf = encodeBundle(b.messages.map((m, i) => perturb(m, i, elapsed, n)).map((m) => encodeMessage(m.address, m.types, m.args)));
      sock.send(buf, o.port, o.host);
      sent++;
      n++;
    }
    lap++;
    if (!o.loop) break;
  }
}
const stop = () => {
  console.log(`sent ${sent} bundles`);
  sock.close();
  process.exit(0);
};
process.on('SIGINT', stop);
await play();
setTimeout(stop, 100);
