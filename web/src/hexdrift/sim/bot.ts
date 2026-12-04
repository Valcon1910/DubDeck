// A simple autopilot that follows the middle of the road. It proves a map can
// be finished and sets the medal times; the learning AI that checks
// community maps later starts from it. Deterministic like the rest.
import { dcos, dsin, clamp } from "./math.ts";
import { loopAxes, pipeAxes, pipeTop, RING } from "./road.ts";
const TAU = 6.283185307179586;
import { newRace, pack, step, COUNTDOWN, HZ, type Race } from "./race.ts";
import type { Track } from "./track.ts";

export interface BotTuning { look: number; corner: number; gain: number }
export const DEFAULT_BOT: BotTuning = { look: 4, corner: 15, gain: 2.4 };

export function botInput(r: Race, at: { i: number }, tune: BotTuning = DEFAULT_BOT) {
  const { car, track } = r;
  const line = track.line;
  // Follow progress along the line (search a little behind and ahead; circuits go round).
  const round = !!track.road?.lapLen, N = line.length;
  const pt = (i: number) => line[round ? ((i % N) + N) % N : i];
  let best = at.i, bd = Infinity;
  for (let i = round ? at.i - 4 : Math.max(0, at.i - 4); i < (round ? at.i + 24 : Math.min(N, at.i + 24)); i++) {
    const p = pt(i);
    const d = (p.x - car.x) ** 2 + (p.z - car.z) ** 2 + ((p.y - car.y) * 0.3) ** 2;
    if (d < bd) { bd = d; best = round ? ((i % N) + N) % N : i; }
  }
  // Lost (after a respawn): look along the whole line.
  if (bd > 400) {
    // Ahead first (after a wall ride or a long jump it has only moved on),
    // then anywhere.
    for (let i = at.i; i < line.length; i++) {
      const p = line[i];
      const d = (p.x - car.x) ** 2 + (p.z - car.z) ** 2 + ((p.y - car.y) * 0.3) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
  }
  if (bd > 400) {
    for (let i = 0; i < line.length; i++) {
      const p = line[i];
      const d = (p.x - car.x) ** 2 + (p.z - car.z) ** 2 + ((p.y - car.y) * 0.3) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
  }
  at.i = best;
  // Loops: flat out, kept to the middle.
  if (car.loop >= 0) {
    // Toward the middle, easing off as it gets there (no weaving into the rails).
    const L = track.road!.loops[car.loop], A = loopAxes(L, car.ls / L.r);
    const vr = car.vx * A[6] + car.vy * A[7] + car.vz * A[8];
    return pack({ steer: clamp(-(car.ll * 0.25 + vr * 0.12), -1, 1), gas: true, brake: false, drift: false, respawn: false });
  }
  // Wall rides: up onto the wall before the road runs out, ride it over the
  // gap, and back down once the road is there again.
  if (car.pipe >= 0) {
    const P = track.road!.pipes[car.pipe], A = pipeAxes(P, car.ls, car.ll);
    const ve = car.vx * A[3] + car.vy * A[4] + car.vz * A[5];
    const up = car.vx * A[6] + car.vy * A[7] + car.vz * A[8];
    let ride = car.ls < P.g1 ? 0.7 * P.R * Math.min(pipeTop(P, car.ls + ve * 0.3), 1.2) : -2;
    if (P.peak >= RING) {
      // A ring: climb as the wall allows, all the way round once it closes,
      // then hold low on its foot until the road is back.
      // Once round, timed to come back to its foot just before the ring opens again.
      const a = P.g0 - 45, b = P.g1 - (P.g1 - P.g0) * 0.3;
      const path = TAU * P.R * clamp((car.ls + ve * 0.2 - a) / (b - a), 0, 1) + 8;
      const round = car.ls > (P.g0 + P.g1) / 2 && car.ll < P.R * 2;
      const top = pipeTop(P, car.ls + ve * 0.35);
      ride = car.ls > P.g1 + 4 || round ? -2 : top > TAU - 0.01 ? path : Math.min(path, 0.92 * P.R * top);
    }
    const want = P.peak >= RING ? clamp((ride - car.ll) * 2, -14, 34) : clamp((ride - car.ll) * 1.5, -14, 10);
    const e = ve > 10 ? ve : 10;
    return pack({ steer: clamp(P.w * (want - up) / e * 8, -1, 1), gas: true, brake: false, drift: false, respawn: false });
  }
  if (car.grounded) for (const P of track.road?.pipes ?? []) {
    const u = (car.x - P.x) * P.fx + (car.z - P.z) * P.fz;
    const o = ((car.x - P.x) * P.rx + (car.z - P.z) * P.rz) * P.w;
    if (u < -40 || u > P.g0 || o < -P.hw - 2 || o > P.hw + 6) continue;
    // Toward the wall's foot, but not off the road's edge before the wall is there.
    const ve = car.vx * P.fx + car.vz * P.fz, vo = (car.vx * P.rx + car.vz * P.rz) * P.w;
    const aim = pipeTop(P, u + ve * 0.25) * P.R > 2 ? P.hw + 3 : P.hw - 2.5;
    const want = clamp((aim - o) * 1.5, -12, 12);
    const e = ve > 10 ? ve : 10;
    return pack({ steer: clamp(P.w * (want - vo) / e * 8, -1, 1), gas: ve < 52, brake: ve > 52 + 4, drift: false, respawn: false });
  }
  for (const L of track.road?.loops ?? []) {
    // The road's way into it (the loop itself stands turned a little).
    const hx = dsin(L.yaw), hz = dcos(L.yaw);
    const along = (car.x - L.x) * hx + (car.z - L.z) * hz, lat = (car.x - L.x) * -hz + (car.z - L.z) * hx;
    if (along > -90 && along < 0 && lat > -L.hw - 3 && lat < L.hw + 3 && car.grounded) {
      const fx = dsin(car.yaw), fz = dcos(car.yaw);
      // Aim at the loop's foot, straight on.
      const aim = clamp(-along * 0.5, 6, 40);
      const ax = L.x + hx * aim - car.x, az = L.z + hz * aim - car.z;
      const l = Math.sqrt(ax * ax + az * az) || 1;
      const cross = (fz * ax - fx * az) / l;
      return pack({ steer: clamp(-cross * 2.4, -1, 1), gas: true, brake: false, drift: false, respawn: false });
    }
  }
  const sp = Math.abs(car.speed);
  const look = best + Math.round(tune.look + sp / 12);
  const t = round ? pt(look) : line[Math.min(N - 1, look)];
  const fx = dsin(car.yaw), fz = dcos(car.yaw);
  const dx = t.x - car.x, dz = t.z - car.z;
  const len = Math.sqrt(dx * dx + dz * dz) || 1;
  const cross = (fz * dx - fx * dz) / len; // > 0: target is to the left
  const ahead = (fx * dx + fz * dz) / len;
  const steer = ahead < 0 ? (cross > 0 ? -1 : 1) : clamp(-cross * tune.gain, -1, 1);
  // Slow for sharp turns further ahead.
  const far = round ? pt(best + 6 + Math.round(sp / 5)) : line[Math.min(N - 1, best + 6 + Math.round(sp / 5))];
  const ex = far.x - car.x, ez = far.z - car.z, el = Math.sqrt(ex * ex + ez * ez) || 1;
  const bend = 1 - Math.abs(fx * ex + fz * ez) / el;
  const limit = tune.corner + 34 * (1 - Math.min(1, bend * 3));
  const brake = car.grounded && sp > limit && bend > 0.08;
  return pack({ steer, gas: !brake, brake, drift: false, respawn: false });
}

/** Drives a whole map; the finish time in steps, or null if it can't. */
export function botRun(track: Track, tune: BotTuning = DEFAULT_BOT, maxSeconds = 300): { ticks: number; inputs: number[] } | null {
  const r = newRace(track);
  const at = { i: 0 };
  for (let t = 0; t < COUNTDOWN + maxSeconds * HZ; t++) {
    step(r, r.phase === "running" ? botInput(r, at, tune) : 0);
    if (r.phase === "finished") return { ticks: r.finishTicks, inputs: r.inputs };
  }
  return null;
}
